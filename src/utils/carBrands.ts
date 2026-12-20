export interface CarBrandInfo {
  name: string;
  slug: string;
  aliases?: string[];
}

const BRAND_DEFS: CarBrandInfo[] = [
  { name: 'Mahindra', slug: 'mahindra' },
  { name: 'Hyundai', slug: 'hyundai' },
  { name: 'Suzuki', slug: 'suzuki' },
  { name: 'MG', slug: 'mg' },
  { name: 'Volkswagen', slug: 'volkswagen', aliases: ['vw'] },
  { name: 'Fiat', slug: 'fiat' },
  { name: 'Renault', slug: 'renault' },
  { name: 'Peugeot', slug: 'peugeot' },
  { name: 'Dacia', slug: 'dacia' },
  { name: 'Toyota', slug: 'toyota' },
  { name: 'Kia', slug: 'kia' },
  { name: 'Citroën', slug: 'citroen', aliases: ['citroen'] },
  { name: 'Nissan', slug: 'nissan' },
  { name: 'Ford', slug: 'ford' },
  { name: 'Seat', slug: 'seat' },
  { name: 'Audi', slug: 'audi' },
  { name: 'BMW', slug: 'bmw' },
  { name: 'Skoda', slug: 'skoda', aliases: ['škoda'] },
  { name: 'Opel', slug: 'opel' },
];

export function getCarBrandSlug(brandName?: string): string | null {
  const clean = (brandName || '').trim().toLowerCase();
  if (!clean) return null;
  const match = BRAND_DEFS.find(
    (b) =>
      clean === b.name.toLowerCase() ||
      clean.includes(b.name.toLowerCase()) ||
      b.aliases?.some((a) => clean === a || clean.includes(a)),
  );
  return match ? match.slug : null;
}

export function resolveCarHexColor(colorName?: string): string {
  const c = (colorName || '').trim().toLowerCase();
  if (!c) return '#1E2440';
  if (/^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(c)) return c;
  if (c.includes('blanc') || c.includes('white')) return '#FFFFFF';
  if (c.includes('noir') || c.includes('black')) return '#18181B';
  if (c.includes('gris') || c.includes('grey') || c.includes('gray') || c.includes('argent') || c.includes('silver')) return '#64748B';
  if (c.includes('rouge') || c.includes('red')) return '#DC2626';
  if (c.includes('bleu') || c.includes('blue')) return '#2563EB';
  if (c.includes('vert') || c.includes('green')) return '#16A34A';
  if (c.includes('jaune') || c.includes('yellow') || c.includes('or') || c.includes('gold')) return '#EAB308';
  if (c.includes('orange')) return '#EA580C';
  if (c.includes('marron') || c.includes('brown') || c.includes('beige')) return '#78350F';
  return '#1E2440';
}

export function isLightHex(hex: string): boolean {
  const clean = hex.replace('#', '');
  const full =
    clean.length === 3
      ? clean
          .split('')
          .map((ch) => ch + ch)
          .join('')
      : clean;
  if (!/^[0-9a-f]{6}$/i.test(full)) return false;
  const r = parseInt(full.slice(0, 2), 16);
  const g = parseInt(full.slice(2, 4), 16);
  const b = parseInt(full.slice(4, 6), 16);
  return 0.299 * r + 0.587 * g + 0.114 * b > 180;
}
