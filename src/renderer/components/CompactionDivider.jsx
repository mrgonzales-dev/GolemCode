import { Minimize2 } from 'lucide-react';

export function CompactionDivider({ item }) {
  const label = item.source === 'automatic' ? 'Context compacted automatically' : 'Context compacted';
  return (
    <div className="compaction-divider" role="separator" aria-label={label}>
      <span className="compaction-rule" aria-hidden="true" />
      <span className="compaction-label">
        <Minimize2 size={12} aria-hidden="true" />
        {label}
      </span>
      <span className="compaction-rule" aria-hidden="true" />
    </div>
  );
}
