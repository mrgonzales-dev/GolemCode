import { CornerUpRight, FileText } from 'lucide-react';
import { steerMarker } from '../lib/queueDisplay.js';

export function SteerMessage({ item }) {
  const { label, title } = steerMarker(item);
  return (
    <div className={'steer-item' + (item.status === 'cancelled' ? ' cancelled' : '')} data-steer-status={item.status}>
      <div className="steer-marker" title={title}>
        <CornerUpRight size={12} aria-hidden="true" />
        <span>{label}</span>
      </div>
      <div className="steer-bubble">
        {item.text && <div>{item.text}</div>}
        {item.attachments?.length > 0 && (
          <div className="message-files">
            {item.attachments.map((file, index) => (
              <span key={index}>
                <FileText size={13} aria-hidden="true" />
                {file}
              </span>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
