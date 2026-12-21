export function PermissionCard({ item, reply }) {
  return (
    <div className="approval">
      <strong>Permission requested</strong>
      <p>{item.name}</p>
      {item.resources.length > 0 && <pre>{item.resources.join('\n')}</pre>}
      <div className="approval-actions">
        <button type="button" disabled={item.replying} onClick={() => reply({ id: item.id, decision: 'once' })}>
          Allow once
        </button>
        {item.save?.length > 0 && (
          <button type="button" disabled={item.replying} onClick={() => reply({ id: item.id, decision: 'always' })}>
            Always allow
          </button>
        )}
        <button type="button" disabled={item.replying} onClick={() => reply({ id: item.id, decision: 'reject' })}>
          Deny
        </button>
      </div>
    </div>
  );
}
