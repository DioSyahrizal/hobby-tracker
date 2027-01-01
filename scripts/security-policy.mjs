import assert from 'node:assert/strict';
import semver from 'semver';

export function checkNode(version, releases, schedule, today) {
  assert(semver.valid(version), 'Expected an exact Node version in .nvmrc');
  const line = 'v' + semver.major(version);
  assert(schedule[line]?.end > today, 'Node release line is unsupported or missing');
  assert(
    releases.some((r) => r.version === 'v' + version),
    'Node release missing from index',
  );
  const security = releases.filter((r) => r.security && r.version.startsWith(line + '.'));
  assert(security.length > 0, 'Node security release data missing');
  const newer = security.find((r) => semver.gt(r.version, version));
  assert(!newer, 'Update .nvmrc for Node security release ' + newer?.version);
}

export function collect(report, packages, tool, vendors) {
  const expected = new Set([...packages, tool]);
  const found = new Set();
  const matches = new Map();
  const levels = ['low', 'moderate', 'high', 'critical', 'unknown'];

  function add(pkg, id, value) {
    let severity = value?.toLowerCase();
    if (severity === 'medium') severity = 'moderate';
    if (!levels.includes(severity)) severity = 'unknown';
    const key = pkg + ' ' + id;
    const previous = matches.get(key);
    if (!previous || levels.indexOf(severity) > levels.indexOf(previous.severity)) {
      matches.set(key, { package: pkg, id, severity });
    }
  }

  for (const result of report.results) {
    for (const entry of result.packages) {
      const pkg = entry.package.name + '@' + entry.package.version;
      assert.equal(entry.package.ecosystem, 'npm');
      found.add(pkg);
      for (const v of entry.vulnerabilities ?? []) {
        if (!v.withdrawn) add(pkg, v.id, v.database_specific?.severity);
      }
    }
  }
  assert.deepEqual(found, expected, 'OSV inventory differs from lockfile and pinned toolchain');

  // Some publisher advisories precede the OSV bulk feed. Match actual installed versions.
  for (const advisory of vendors) {
    if (advisory.withdrawn_at) continue;
    for (const affected of advisory.vulnerabilities) {
      if (affected.package.ecosystem !== 'npm') continue;
      const name =
        affected.package.name.trim() ||
        (advisory.ghsa_id === 'GHSA-cjw9-ghj4-fwxf' ? 'fast-jwt' : '');
      assert(name, 'Missing advisory package for ' + advisory.ghsa_id);
      for (const pkg of expected) {
        if (!pkg.startsWith(name + '@')) continue;
        const range = affected.vulnerable_version_range
          .replaceAll(',', ' ')
          .replaceAll(';', ' || ')
          .replaceAll('≤', '<=')
          .replace('7.0.0 <= 7.4.0', '>=7.0.0 <=7.4.0');
        assert(range.trim() && semver.validRange(range), 'Invalid range for ' + advisory.ghsa_id);
        if (semver.satisfies(pkg.slice(name.length + 1), range)) {
          add(pkg, advisory.ghsa_id, advisory.severity);
        }
      }
    }
  }
  return [...matches.values()];
}

function validExpiry(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value + 'T00:00:00Z');
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

export function decision(finding, baseline, today) {
  const { severity } = finding;
  if (severity === 'low') return 'report';
  if (severity !== 'moderate') return 'block';
  const reviewed = baseline.find(
    (row) =>
      row.package === finding.package &&
      row.id === finding.id &&
      row.severity === severity &&
      row.reason.trim() &&
      validExpiry(row.expires) &&
      row.expires > today,
  );
  return reviewed ? 'review by ' + reviewed.expires : 'block';
}
