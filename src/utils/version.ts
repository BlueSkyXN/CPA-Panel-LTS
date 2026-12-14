const VERSION_PLACEHOLDERS = new Set([
  'unknown',
  'dev',
  'none',
  'null',
  'n/a',
  'not set',
  'unset',
]);

export function normalizeReportedVersion(value: unknown): string | null {
  if (typeof value !== 'string' && typeof value !== 'number') return null;

  const version = String(value).trim();
  if (!version || VERSION_PLACEHOLDERS.has(version.toLowerCase())) return null;
  return version;
}

const VERSION_PATTERN =
  /^v?(\d+(?:\.\d+)*)(?:-([\da-z-]+(?:\.[\da-z-]+)*))?(?:\+[\da-z-]+(?:\.[\da-z-]+)*)?$/i;

function parseSemverVersion(value: unknown) {
  const version = normalizeReportedVersion(value);
  if (!version) return null;
  const match = version.match(VERSION_PATTERN);
  if (!match) return null;
  return {
    core: match[1].split('.').map(BigInt),
    // Accept compact release candidates (rc10) as well as dotted ones (rc.10).
    prerelease: match[2]?.replace(/^rc(\d+)(?=\.|$)/i, 'rc.$1').split('.'),
  };
}

function parseVersionSegments(value: unknown): number[] | null {
  const version = normalizeReportedVersion(value);
  if (!version) return null;

  const withoutBuild = version.split('+', 1)[0];
  const parts = withoutBuild
    .replace(/^v/i, '')
    .split(/[^0-9]+/)
    .filter(Boolean)
    .map((segment) => Number.parseInt(segment, 10))
    .filter(Number.isFinite);
  return parts.length ? parts : null;
}

export function compareVersions(latest: unknown, current: unknown): number | null {
  const a = parseSemverVersion(latest);
  const b = parseSemverVersion(current);
  if (a && b) {
    for (let i = 0; i < Math.max(a.core.length, b.core.length); i += 1) {
      const left = a.core[i] ?? 0n;
      const right = b.core[i] ?? 0n;
      if (left !== right) return left > right ? 1 : -1;
    }
    if (!a.prerelease) return b.prerelease ? 1 : 0;
    if (!b.prerelease) return -1;
    for (let i = 0; i < Math.max(a.prerelease.length, b.prerelease.length); i += 1) {
      const left = a.prerelease[i];
      const right = b.prerelease[i];
      if (left === undefined) return -1;
      if (right === undefined) return 1;
      if (left === right) continue;
      const leftNumeric = /^\d+$/.test(left);
      const rightNumeric = /^\d+$/.test(right);
      if (leftNumeric !== rightNumeric) return leftNumeric ? -1 : 1;
      if (!leftNumeric) return left > right ? 1 : -1;
      const diff = BigInt(left) - BigInt(right);
      if (diff !== 0n) return diff > 0n ? 1 : -1;
    }
    return 0;
  }

  const latestParts = parseVersionSegments(latest);
  const currentParts = parseVersionSegments(current);
  if (!latestParts || !currentParts) return null;

  const length = Math.max(latestParts.length, currentParts.length);
  for (let index = 0; index < length; index += 1) {
    const latestPart = latestParts[index] || 0;
    const currentPart = currentParts[index] || 0;
    if (latestPart > currentPart) return 1;
    if (latestPart < currentPart) return -1;
  }
  return 0;
}
