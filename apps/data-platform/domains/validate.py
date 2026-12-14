"""Validate isolated HTTP records from one domain against its locked v1 read contract."""
from copy import deepcopy
from datetime import datetime
from hashlib import sha256
import json
from pathlib import Path
import re
import sys

from jsonschema import Draft202012Validator, FormatChecker
from referencing import Registry, Resource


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


def formats():
    checker = FormatChecker()

    @checker.checks('date-time', raises=ValueError)
    def utc(value):
        return not isinstance(value, str) or bool(datetime.strptime(value, '%Y-%m-%dT%H:%M:%S.%fZ'))

    @checker.checks('infomat-symbol')
    def symbol(value):
        return not isinstance(value, str) or all(c.isalnum() or c in '_.:-' for c in value)

    @checker.checks('infomat-nonnegative-six')
    def decimal(value):
        return not isinstance(value, str) or (
            bool(re.fullmatch(r'(?:0|[1-9][0-9]{0,9})\.[0-9]{6}', value)) and
            int(value.replace('.', '')) <= 9007199254740991)

    return checker


def contract(root):
    # The calling Node service pins the manifest separately. Check every referenced byte again.
    manifest = decode((root / 'lock-v1.json').read_bytes())
    entries = manifest['files']
    names = [name for name in entries if re.fullmatch('[a-z][a-z0-9-]*-v1[.]schema[.]json', name)]
    require(len(names) == 1 and set(entries) == {names[0], 'openapi-v1.json', 'REVIEW.md'}, 'lock-files')
    files = {}
    for name, digest in entries.items():
        raw = (root / name).read_bytes()
        require(sha256(raw).hexdigest() == digest, 'lock-digest')
        if name.endswith('.json'):
            files[name] = decode(raw)
    schema, api = files[names[0]], files['openapi-v1.json']
    require(manifest['scope'] == 'isolated' and manifest['version'] == schema['version'] ==
            api['info']['version'] == schema['$defs']['Meta']['properties']['contract']['const'], 'lock-version')
    Draft202012Validator.check_schema(schema)
    registry = Registry().with_resource(schema['$id'], Resource.from_contents(schema))
    checker = formats()

    def compile_schema(node):
        if '$ref' in node:
            ref = node['$ref']
            require(ref.startswith(names[0] + '#/$defs/'), 'non-local-reference')
            node = {'$ref': schema['$id'] + ref[len(names[0]):]}
        return Draft202012Validator(node, registry=registry, format_checker=checker)

    responses, queries = {}, {}
    for path, resource in api['paths'].items():
        operation = resource['get']
        queries[path] = {p['name']: (p['required'], p['schema']['type'], compile_schema(p['schema']))
                         for p in operation['parameters'] if p['in'] == 'query'}
        for status, response in operation['responses'].items():
            if '$ref' in response:
                response = api['components']['responses'][response['$ref'].removeprefix('#/components/responses/')]
            node = response['content']['application/json']['schema']
            responses[path, int(status)] = compile_schema(node), response['description']
    return queries, responses


def query_matches(query, specs):
    if not isinstance(query, dict) or not query.keys() <= specs.keys():
        return False
    for name, (required, kind, checker) in specs.items():
        if name not in query:
            if required:
                return False
            continue
        value = query[name]
        if not isinstance(value, str):
            return False
        if kind == 'integer':
            if not re.fullmatch(r'0|[1-9][0-9]{0,15}', value):
                return False
            value = int(value)
        elif kind == 'array':
            value = value.split(',')
        if not checker.is_valid(value):
            return False
    return True


def validate(root, records):
    queries, responses = contract(root)

    def valid(row):
        fields = {'path', 'status', 'traceId', 'body'}
        if not isinstance(row, dict) or set(row) not in (fields, fields | {'query'}):
            return False
        path, status, trace, body = (row[k] for k in ('path', 'status', 'traceId', 'body'))
        if not isinstance(path, str) or type(status) is not int or (path, status) not in responses:
            return False
        checker, name = responses[path, status]
        if not checker.is_valid(body) or not isinstance(trace, str) or body.get('meta', body)['traceId'] != trace:
            return False
        if status != 200:
            return body['error'] == name
        return 'query' not in row or query_matches(row['query'], queries[path])

    require(isinstance(records, list), 'expected-records')
    success, errors = {}, {}
    for i, record in enumerate(records):
        require(valid(record), 'invalid-record-' + str(i))
        if record['status'] == 200:
            success[record['path']] = record
        else:
            errors[record['status']] = record
    require(set(success) == set(queries), 'missing-operation')
    require(set(errors) == {400, 401, 403, 404, 405, 409, 429, 503}, 'missing-error')
    rejected = []

    def negative(label, record, mutate):
        sample = deepcopy(record)
        mutate(sample)
        require(not valid(sample), 'accepted-' + label)
        rejected.append(label)

    first = next(iter(success.values()))
    negative('unknown-path', first, lambda r: r.update(path='unknown'))
    negative('trace-mismatch', first, lambda r: r.update(traceId=''))
    negative('error-shape', errors[401], lambda r: r['body'].update(detail=True))
    negative('wrong-status', errors[403], lambda r: r.update(status=404))
    for path, record in success.items():
        negative('extra-field-' + path, record, lambda r: r['body'].update(privateField=True))
        negative('invalid-date-' + path, record, lambda r: r['body']['meta'].update(asOf='2026-02-31T00:00:00.000Z'))
        negative('invalid-mode-' + path, record, lambda r: r['body']['meta'].update(mode='other'))
        negative('wrong-version-' + path, record, lambda r: r['body']['meta'].update(contract='bad'))
        negative('extra-parameter-' + path, record, lambda r: r.setdefault('query', {}).update(unlisted=True))
    return dict(ok=True, records=len(records), success=sorted(success), errors=sorted(errors),
                queries=sum('query' in r and r['status'] == 200 for r in records), rejected=rejected)


if __name__ == '__main__':
    try:
        require(len(sys.argv) == 3, 'expected-contract-directory-and-wire-file')
        print(json.dumps(validate(Path(sys.argv[1]), decode(Path(sys.argv[2]).read_bytes()))))
    except Exception as exc:
        # Return only a safe diagnostic. Do not echo response values.
        reason = str(exc) if type(exc) is ValueError and re.fullmatch('[a-z0-9-]+', str(exc)) else type(exc).__name__
        print(json.dumps(dict(ok=False, reason=reason)))
        sys.exit(1)
