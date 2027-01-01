import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkNode, collect, decision } from './security-policy.mjs';

const today = '2026-12-31';
const finding = { package: 'example@1.0.0', id: 'GHSA-fixture', severity: 'moderate' };
const baseline = [{ ...finding, reason: 'Test only', expires: '2027-01-14' }];
test('only an unexpired exact moderate match passes review', () => {
  assert.match(decision(finding, baseline, today), /^review by/);
  assert.equal(decision(finding, baseline, '2027-01-14'), 'block');
  for (const change of [
    { package: 'example@1.0.1' },
    { id: 'new' },
    { severity: 'critical' },
    { severity: 'high' },
    { severity: 'unknown' },
  ]) {
    assert.equal(decision({ ...finding, ...change }, baseline, today), 'block');
  }
  assert.equal(decision({ ...finding, severity: 'low' }, [], today), 'report');
});

test('exceptions require a real UTC calendar date, including leap years', () => {
  const check = (expires) => decision(finding, [{ ...baseline[0], expires }], today);
  for (const invalid of [
    '2027-02-31',
    '2027-02-29',
    '2027-04-31',
    '2027-13-01',
    '2027-00-01',
    '2027-1-1',
    null,
  ]) {
    assert.equal(check(invalid), 'block');
  }
  assert.equal(check('2028-02-29'), 'review by 2028-02-29');
});

test('vendor and OSV results combine at the highest severity and require complete coverage', () => {
  const report = {
    results: [
      {
        packages: [
          {
            package: { name: 'example', version: '1.0.0', ecosystem: 'npm' },
            vulnerabilities: [{ id: finding.id, database_specific: { severity: 'MODERATE' } }],
          },
          { package: { name: 'pnpm', version: '10.0.0', ecosystem: 'npm' } },
        ],
      },
    ],
  };
  const vendor = {
    ghsa_id: finding.id,
    severity: 'high',
    vulnerabilities: [
      {
        package: { name: 'example', ecosystem: 'npm' },
        vulnerable_version_range: '>= 1.0.0, < 1.0.1',
      },
    ],
  };
  const scan = (rows) => collect(report, [finding.package], 'pnpm@10.0.0', rows);
  assert.deepEqual(scan([vendor]), [{ ...finding, severity: 'high' }]);
  assert.deepEqual(scan([{ ...vendor, withdrawn_at: today }]), [finding]);
  assert.throws(
    () => collect(report, [finding.package, 'missing@1.0.0'], 'pnpm@10.0.0', []),
    /inventory/,
  );
  vendor.vulnerabilities[0].vulnerable_version_range = 'unparseable';
  assert.throws(() => scan([vendor]), /Invalid range/);
});

test('unsupported Node lines and pending security releases fail', () => {
  const index = [
    { version: 'v24.2.0', security: true },
    { version: 'v24.1.0', security: false },
  ];
  const schedule = { v24: { end: '2028-04-30' } };
  checkNode('24.2.0', index, schedule, today);
  assert.throws(() => checkNode('24.1.0', index, schedule, today), /security release/);
  assert.throws(() => checkNode('24.2.0', index, schedule, '2028-05-01'), /unsupported/);
});
