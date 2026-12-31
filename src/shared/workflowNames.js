export const workflowNameKey = (name) => name.normalize('NFKC').trim().toLowerCase();
export const formatWorkflowName = (name) => (/\s/u.test(name) ? '"' + name + '"' : name);
