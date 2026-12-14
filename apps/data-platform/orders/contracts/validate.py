"""Check isolated production order HTTP evidence against the reviewed v1 contracts."""
from copy import deepcopy
from datetime import datetime
from hashlib import sha256
import json
from pathlib import Path
import re
import sys

from jsonschema import Draft202012Validator, FormatChecker
from referencing import Registry, Resource

ROOT = Path(__file__).resolve().parent
PIN = '0d2ff378b1ddd80fba57f26c991a6bb25c32992288db4a84b279376f029af326'
SCHEMA = 'orders-v1.schema.json'
BASE = '/api/orders/v1/'
MAX = 9007199254740991


def require(condition, reason):
    if not condition:
        raise ValueError(reason)


def unique(pairs):
    obj = dict(pairs)
    require(len(obj) == len(pairs), 'duplicate-key')
    return obj


def decode(raw):
    return json.loads(raw.decode('utf-8-sig'), object_pairs_hook=unique,
                      parse_constant=lambda _: require(False, 'invalid-number'))


def load_contract():
    raw = (ROOT / 'lock-v1.json').read_bytes()
    require(sha256(raw).hexdigest() == PIN, 'lock-manifest')
    files = {}
    for name, expected in decode(raw)['files'].items():
        data = (ROOT / name).read_bytes()
        require(sha256(data).hexdigest() == expected, 'lock-digest')
        if name.endswith('.json'):
            files[name] = decode(data)
    api, schema = files['openapi-v1.json'], files[SCHEMA]
    Draft202012Validator.check_schema(schema)
    registry = Registry().with_resource(schema['$id'], Resource.from_contents(schema))
    formats = FormatChecker()

    @formats.checks('date-time', raises=ValueError)
    def utc(value):
        return not isinstance(value, str) or bool(datetime.strptime(value, '%Y-%m-%dT%H:%M:%S.%fZ'))

    @formats.checks('infomat-symbol')
    def symbol(value):
        return not isinstance(value, str) or all(c.isalnum() or c in '_.:-' for c in value)

    def compile_schema(node):
        if '$ref' in node:
            ref = node['$ref']
            require(ref.startswith(SCHEMA + '#/$defs/'), 'reference')
            node = {'$ref': schema['$id'] + ref[len(SCHEMA):]}
        return Draft202012Validator(node, registry=registry, format_checker=formats)

    responses, queries = {}, {}
    for path, resource in api['paths'].items():
        op = resource['get']
        queries[path] = {
            p['name']: (p['required'], p['schema']['type'], compile_schema(p['schema']))
            for p in op['parameters'] if p['in'] == 'query'
        }
        for status, response in op['responses'].items():
            if '$ref' in response:
                name = response['$ref'].removeprefix('#/components/responses/')
                response = api['components']['responses'][name]
            body = response['content']['application/json']['schema']
            responses[path, int(status)] = compile_schema(body), response['description']
    return responses, queries


def valid_query(values, specs):
    if not isinstance(values, dict) or not values.keys() <= specs.keys():
        return False
    for name, (required, kind, checker) in specs.items():
        if name not in values:
            if required:
                return False
            continue
        value = values[name]
        if not isinstance(value, str):
            return False
        if kind == 'integer':
            if not re.fullmatch(r'0|[1-9][0-9]{0,15}', value):
                return False
            value = int(value)
        if not checker.is_valid(value):
            return False
    return True


def consistent(row):
    # The wire format fixes the scale. Compare in millionths with integer arithmetic.
    planned, actual, variance = [int(row[k].replace('.', '')) for k in ('planned', 'actual', 'variance')]
    return (max(planned, actual, abs(variance)) <= MAX and actual - planned == variance
            and type(row['planVersion']) is int and type(row['position']) is int
            and all(len(row[k].encode('utf-16-le')) <= 2 * limit
                    for k, limit in [('code', 128), ('unit', 64)]))


def valid(record, responses, queries):
    keys = {'path', 'status', 'traceId', 'body'}
    if not isinstance(record, dict) or set(record) not in (keys, keys | {'query'}):
        return False
    path, status, trace, body = (record[k] for k in ('path', 'status', 'traceId', 'body'))
    if not isinstance(path, str) or type(status) is not int or (path, status) not in responses:
        return False
    checker, name = responses[path, status]
    if not checker.is_valid(body) or trace != body.get('meta', body)['traceId']:
        return False
    if status != 200:
        return body['error'] == name
    q = record.get('query')
    if 'query' in record and not valid_query(q, queries[path]):
        return False
    if 'item' in body:
        row = body['item']
        return (consistent(row) and (q is None or
                (all(q[k] == row[k] for k in ('ledger', 'orderId', 'lineId')) and
                 ('at' not in q or row['at'] <= q['at']))))
    rows = body['changes']
    if type(body['next']) is not int:
        return False
    if q and len(rows) > int(q.get('limit', 30)):
        return False
    previous = int(q['after']) if q else 0
    ledger = q['ledger'] if q else (rows[0]['ledger'] if rows else None)
    ids = set()
    for row in rows:
        if (not consistent(row) or row['ledger'] != ledger or row['position'] <= previous
                or row['eventId'] in ids):
            return False
        previous = row['position']
        ids.add(row['eventId'])
    return (not rows and q is None) or previous == body['next']


def validate(records):
    responses, queries = load_contract()
    require(isinstance(records, list), 'expected-array')
    success, failure, changes = {}, {}, None
    for i, record in enumerate(records):
        require(valid(record, responses, queries), 'invalid-record-' + str(i))
        if record['status'] == 200:
            success[record['path']] = record
            if record['body'].get('changes'):
                changes = record
        else:
            failure[record['status']] = record
    require(set(success) == set(queries), 'missing-operation')
    require(set(failure) == {s for _, s in responses if s != 200}, 'missing-error')
    require(changes is not None, 'missing-nonempty-changes')
    rejected = []

    def negative(label, record, mutate):
        sample = deepcopy(record)
        mutate(sample)
        require(not valid(sample, responses, queries), 'accepted-' + label)
        rejected.append(label)

    line, history = success[BASE + 'line'], success[BASE + 'history']
    negative('extra-field', line, lambda r: r['body']['item'].update(private=True))
    negative('invalid-state', line, lambda r: r['body']['item'].update(state='unknown'))
    negative('invalid-symbol', line, lambda r: r['body']['item'].update(eventId='a/b'))
    negative('invalid-version', line, lambda r: r['body']['item'].update(planVersion=0))
    negative('invalid-date', history, lambda r: r['body']['item'].update(at='2026-02-29T00:00:00.000Z'))
    negative('precision', line, lambda r: r['body']['item'].update(actual='0.0000001'))
    negative('negative-zero', line, lambda r: r['body']['item'].update(variance='-0.000000'))
    negative('overflow', line, lambda r: r['body']['item'].update(
        actual='9007199254.740992', planned='9007199254.740992', variance='0.000000'))
    negative('wrong-variance', line, lambda r: r['body']['item'].update(
        actual='2.000000', planned='1.000000', variance='-1.000000'))
    negative('offset', changes, lambda r: r['body'].update(next=0))
    negative('repeated-position', changes, lambda r: r['body']['changes'].append(r['body']['changes'][-1]))
    negative('empty-more', changes, lambda r: r['body'].update(changes=[], more=True))
    negative('trace-mismatch', history, lambda r: r.update(traceId=''))
    negative('status-mismatch', failure[403], lambda r: r['body'].update(error='NOT_FOUND'))
    negative('unknown-endpoint', line, lambda r: r.update(path='unknown'))
    if 'query' in line:
        negative('ledger-mismatch', line, lambda r: r['query'].update(
            ledger='X' if r['query']['ledger'] != 'X' else 'Y'))
    if 'query' in changes:
        negative('inclusive-after', changes, lambda r: r['query'].update(
            after=str(r['body']['changes'][0]['position'])))
    return dict(ok=True, records=len(records), success=sorted(success), errors=sorted(failure),
                queries=sum('query' in value and value['status'] == 200 for value in records),
                rejected=rejected)


if __name__ == '__main__':
    try:
        require(len(sys.argv) == 2, 'expected-file')
        print(json.dumps(validate(decode(Path(sys.argv[1]).read_bytes()))))
    except Exception as exc:
        # Never echo submitted order data or credentials.
        reason = str(exc) if type(exc) is ValueError and re.fullmatch('[a-z0-9-]+', str(exc)) else type(exc).__name__
        print(json.dumps(dict(ok=False, reason=reason)))
        sys.exit(1)
