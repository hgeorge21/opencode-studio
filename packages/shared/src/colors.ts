export interface FolderColorOption {
  id: string;
  name: string;
  hex: string;
  softBg: string;
  border: string;
}

export const FOLDER_COLORS: readonly FolderColorOption[] = [
  { id: 'slate', name: 'Slate', hex: '#94a3b8', softBg: 'rgba(148, 163, 184, 0.14)', border: 'rgba(148, 163, 184, 0.35)' },
  { id: 'blue', name: 'Cobalt', hex: '#3b82f6', softBg: 'rgba(59, 130, 246, 0.14)', border: 'rgba(59, 130, 246, 0.35)' },
  { id: 'cyan', name: 'Cyan', hex: '#06b6d4', softBg: 'rgba(6, 182, 212, 0.14)', border: 'rgba(6, 182, 212, 0.35)' },
  { id: 'teal', name: 'Teal', hex: '#14b8a6', softBg: 'rgba(20, 184, 166, 0.14)', border: 'rgba(20, 184, 166, 0.35)' },
  { id: 'emerald', name: 'Emerald', hex: '#10b981', softBg: 'rgba(16, 185, 129, 0.14)', border: 'rgba(16, 185, 129, 0.35)' },
  { id: 'lime', name: 'Lime', hex: '#84cc16', softBg: 'rgba(132, 204, 22, 0.14)', border: 'rgba(132, 204, 22, 0.35)' },
  { id: 'amber', name: 'Amber', hex: '#f59e0b', softBg: 'rgba(245, 158, 11, 0.14)', border: 'rgba(245, 158, 11, 0.35)' },
  { id: 'orange', name: 'Orange', hex: '#f97316', softBg: 'rgba(249, 115, 22, 0.14)', border: 'rgba(249, 115, 22, 0.35)' },
  { id: 'rose', name: 'Rose', hex: '#f43f5e', softBg: 'rgba(244, 63, 94, 0.14)', border: 'rgba(244, 63, 94, 0.35)' },
  { id: 'pink', name: 'Pink', hex: '#ec4899', softBg: 'rgba(236, 72, 153, 0.14)', border: 'rgba(236, 72, 153, 0.35)' },
  { id: 'purple', name: 'Purple', hex: '#a855f7', softBg: 'rgba(168, 85, 247, 0.14)', border: 'rgba(168, 85, 247, 0.35)' },
  { id: 'indigo', name: 'Indigo', hex: '#6366f1', softBg: 'rgba(99, 102, 241, 0.14)', border: 'rgba(99, 102, 241, 0.35)' },
] as const;

export const DEFAULT_FOLDER_COLOR = '#3b82f6';

export function resolveColorHex(color: string | null | undefined): string {
  if (!color) return DEFAULT_FOLDER_COLOR;
  const match = FOLDER_COLORS.find((c) => c.id === color || c.hex.toLowerCase() === color.toLowerCase());
  if (match) return match.hex;
  if (/^#[0-9a-fA-F]{6}$/.test(color)) return color;
  return DEFAULT_FOLDER_COLOR;
}
