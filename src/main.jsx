import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import useStore from './store/subtitleStore';
import { t } from './locales';
import './index.css';

class ErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { hasError: false, error: null };
  }

  static getDerivedStateFromError(error) {
    return { hasError: true, error };
  }

  componentDidCatch(error, errorInfo) {
    console.error('[React ErrorBoundary caught]:', error, errorInfo);
  }

  render() {
    if (this.state.hasError) {
      const { language } = useStore.getState();
      return (
        <div style={{
          width: '100vw',
          height: '100vh',
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
          backgroundColor: '#f3ebdd',
          color: '#2f2820',
          fontFamily: "'Be Vietnam Pro', 'Segoe UI', sans-serif",
          padding: 24,
          textAlign: 'center'
        }}>
          <h2 style={{ color: '#a8261c', marginBottom: 12 }}>{t('appCrashed', language)}</h2>
          <p style={{ color: '#5f5344', maxWidth: 500, fontSize: 13, marginBottom: 20 }}>
            {this.state.error?.message}
          </p>
          <button
            onClick={() => window.location.reload()}
            style={{
              padding: '10px 20px',
              backgroundColor: '#b8480e',
              color: '#fff',
              border: 'none',
              borderRadius: 6,
              cursor: 'pointer',
              fontWeight: 600
            }}
          >
            {t('appReload', language)}
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </React.StrictMode>
);
