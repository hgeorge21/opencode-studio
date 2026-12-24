import { FOLDER_COLORS } from '@opencode-studio/shared';

interface ColorPickerProps {
  value: string;
  onChange: (hex: string) => void;
}

export function ColorPicker({ value, onChange }: ColorPickerProps) {
  return (
    <div className="space-y-2">
      <div className="grid grid-cols-6 gap-2">
        {FOLDER_COLORS.map((c) => {
          const active = value.toLowerCase() === c.hex.toLowerCase();
          return (
            <button
              key={c.id}
              type="button"
              title={c.name}
              onClick={() => onChange(c.hex)}
              className={`h-7 w-7 rounded-full border-2 transition-transform hover:scale-110 ${
                active ? 'border-white scale-110 ring-2 ring-white/30' : 'border-transparent'
              }`}
              style={{ backgroundColor: c.hex }}
            />
          );
        })}
      </div>
      <div className="flex items-center gap-2">
        <input
          type="color"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          className="h-7 w-9 cursor-pointer rounded border border-slate-700 bg-slate-900"
        />
        <span className="font-mono text-xs text-slate-400">{value}</span>
      </div>
    </div>
  );
}
