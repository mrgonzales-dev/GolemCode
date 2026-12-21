import { CornerUpRight } from 'lucide-react';
import { splitNamedFiles } from '../lib/attachments.js';
import { steerMarker } from '../lib/queueDisplay.js';
import { MessageAttachments } from './Attachments.jsx';

export function SteerMessage({ item }) {
  const { label, title } = steerMarker(item);
  const images = Array.isArray(item.images) ? item.images : [];
  const files = splitNamedFiles(item.attachments ?? [], images);
  return (
    <div className={'steer-item' + (item.status === 'cancelled' ? ' cancelled' : '')} data-steer-status={item.status}>
      <div className="steer-marker" title={title}>
        <CornerUpRight size={12} aria-hidden="true" />
        <span>{label}</span>
      </div>
      <div className="steer-bubble">
        {item.text && <div>{item.text}</div>}
        <MessageAttachments images={images} files={files} compact />
      </div>
    </div>
  );
}
