// A version is "major.minor" (ADR D05). The newest version first.
export function compareVersions(a: string, b: string): number
{
  const [aMajor = 0, aMinor = 0] = a.split('.').map(Number);
  const [bMajor = 0, bMinor = 0] = b.split('.').map(Number);
  return bMajor - aMajor || bMinor - aMinor;
}
