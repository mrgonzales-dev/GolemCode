import { createRoot } from 'react-dom/client';
import { App } from './App.jsx';
import { ErrorBoundary } from './components/ErrorBoundary.jsx';
import './styles/base.css';
import './styles/shell.css';
import './styles/sidebar.css';
import './styles/agents.css';
import './styles/browser.css';
import './styles/messages.css';
import './styles/approvals.css';
import './styles/minimap.css';
import './styles/composer.css';
import './styles/questions.css';
import './styles/model-picker.css';
import './styles/tools.css';
import './styles/diff.css';
import './styles/history.css';
import './styles/commands.css';
import './styles/queue.css';
import './styles/settings.css';
import './styles/usage.css';
import './styles/changes.css';
import './styles/voice.css';
import './styles/workspace.css';
import './styles/editor.css';
import './styles/attachments.css';

createRoot(document.getElementById('root')).render(
  <ErrorBoundary>
    <App />
  </ErrorBoundary>,
);
