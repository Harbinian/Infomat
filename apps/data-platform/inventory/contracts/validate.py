"""Validate isolated inventory evidence against the local, locked response contracts."""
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
SCHEMA = 'inventory-v1.schema.json'
API = 'openapi-v1.json'


def require(condition, reason):
    if not condition:
        raise ValueError(reason)


def strict_object(pairs):
    result = dict(pairs)
    require(len(result) == len(pairs), 'duplicate-key')
    return result


def read(path):
    return json.loads(path.read_text(encoding='utf-8-sig'), object_pairs_hook=strict_object,
                      parse_constant=lambda value: require(False, 'invalid-number'))


def load_contract():
    lock = read(ROOT / 'lock-v1.json')
    require(lock['version'] == '1.0.0' and lock['scope'] == 'isolated', 'lock-scope')
    for name in [SCHEMA, API, 'REVIEW.md']:
        require(sha256((ROOT / name).read_bytes()).hexdigest() == lock['files'][name], 'lock-digest')
    schema, api = read(ROOT / SCHEMA), read(ROOT / API)
    require(api['info']['version'] == schema['version'] == lock['version'], 'contract-version')
    Draft202012Validator.check_schema(schema)
    registry = Registry().with_resource(schema['$id'], Resource.from_contents(schema))
    formats = FormatChecker()

    @formats.checks('date-time', raises=(ValueError, TypeError))
    def utc(value):
        return not isinstance(value, str) or bool(datetime.strptime(value, '%Y-%m-%dT%H:%M:%S.%fZ'))

    def validator(ref):
        require(ref.startswith(SCHEMA + '#/$defs/'), 'unexpected-reference')
        uri = schema['$id'] + ref[len(SCHEMA):]
        return Draft202012Validator({'$ref': uri}, registry=registry, format_checker=formats)

    responses = {}
    for path, operation in api['paths'].items():
        for status, response in operation['get']['responses'].items():
            if '$ref' in response:
                name = response['$ref'].removeprefix('#/components/responses/')
                response = api['components']['responses'][name]
            ref = response['content']['application/json']['schema']['$ref']
            responses[path, int(status)] = (validator(ref), response['description'])
    topic = api['x-topic']
    responses[topic['name'], 200] = (validator(topic['message']['$ref']), None)
    return responses, topic['name']


def valid(record, responses):
    if type(record) is not dict or set(record) != {'path', 'status', 'traceId', 'body'}:
        return False
    path, status, trace, body = (record[k] for k in ('path', 'status', 'traceId', 'body'))
    if type(path) is not str or type(status) is not int or (path, status) not in responses:
        return False
    validator, name = responses[path, status]
    if not validator.is_valid(body) or not isinstance(trace, str):
        return False
    if body.get('meta', body)['traceId'] != trace or (status != 200 and body['error'] != name):
        return False
    # JSON Schema's $ allows a final newline in some regex engines.
    if not re.fullmatch(r'[a-f0-9-]{36}', trace):
        return False
    return True


def validate(records):
    responses, topic = load_contract()
    require(isinstance(records, list), 'expected-array')
    success, failures = {}, {}
    for i, record in enumerate(records):
        require(valid(record, responses), f'invalid-record-{i}')
        if record['status'] == 200:
            success[record['path']] = record
        else:
            failures[record['status']] = record
    require(set(success) == {p for p, s in responses if s == 200}, 'missing-operation-or-message')
    require(set(failures) == {s for _, s in responses if s != 200}, 'missing-error-status')
    rejected = []

    def negative(name, record, mutate):
        sample = deepcopy(record)
        mutate(sample)
        require(not valid(sample, responses), 'negative-accepted-' + name)
        rejected.append(name)

    base = '/api/inventory/v1/'
    negative('extra-field', success[base + 'item'], lambda r: r['body']['item'].update(private=True))
    negative('empty-specification', success[base + 'item'], lambda r: r['body']['item'].update(specification=' '))
    negative('invalid-page-cursor', success[base + 'items'], lambda r: r['body'].update(next='short'))
    negative('invalid-change-time', success[base + 'changes'],
             lambda r: r['body']['meta'].update(asOf='2026-02-31T00:00:00.000Z'))
    negative('invalid-event', success[topic], lambda r: r['body'].update(kind='deleted'))
    negative('trace-mismatch', success[topic], lambda r: r.update(traceId=''))
    negative('error-mismatch', failures[403], lambda r: r['body'].update(error='NOT_FOUND'))
    negative('unknown-route', success[topic], lambda r: r.update(path='unknown'))
    return dict(ok=True, records=len(records), success=sorted(success), errors=sorted(failures),
                rejected=rejected)


if __name__ == '__main__':
    try:
        require(len(sys.argv) == 2, 'expected-one-evidence-file')
        print(json.dumps(validate(read(Path(sys.argv[1])))))
    except Exception as exc:
        # Evidence may contain operational identifiers. Do not echo rejected values.
        reason = str(exc) if type(exc) is ValueError else type(exc).__name__
        print(json.dumps(dict(ok=False, reason=reason)))
        sys.exit(1)
