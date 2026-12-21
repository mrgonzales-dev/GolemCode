export const encodeAttachments = (attachments = []) =>
  JSON.stringify(attachments.map(({ name, bytes }) => ({ name, data: Buffer.from(bytes).toString('base64') })));

export const decodeAttachments = (text) =>
  JSON.parse(text).map(({ name, data }) => ({ name, bytes: new Uint8Array(Buffer.from(data, 'base64')) }));

export const hydrateProject = (row) => ({
  id: row.id,
  title: row.title,
  workspaceRoot: row.workspace_root,
  created: row.created,
  updated: row.updated,
});
