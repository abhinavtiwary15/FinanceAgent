import React from 'react';

export class ErrorBoundary extends React.Component {
  state = { hasError: false, error: null, errorInfo: null };

  static getDerivedStateFromError(error) {
    return { hasError: true, error };
  }

  componentDidCatch(error, errorInfo) {
    console.error('[FinAgent Error Boundary caught]', error, errorInfo);
    this.setState({ errorInfo });
  }

  render() {
    if (!this.state.hasError) return this.props.children;

    return (
      <section className="df-panel df-recovery space-y-4" aria-labelledby="workspace-error-title">
        <h2 id="workspace-error-title" className="df-section-heading">This page couldn’t load</h2>
        <p className="df-notice" data-tone="error" role="alert">{this.state.error?.message || 'Unknown error'}</p>
        <p className="df-muted">Retry this page, reload the workspace, or choose another screen from the navigation.</p>
        <details>
          <summary className="cursor-pointer font-semibold">Show component stack trace</summary>
          <pre className="df-identifier df-muted">{this.state.errorInfo?.componentStack}</pre>
        </details>
        <div className="flex flex-wrap gap-3">
          <button className="df-button df-button-primary" type="button"
            onClick={() => this.setState({ hasError: false, error: null, errorInfo: null })}>Retry</button>
          <button className="df-button df-button-secondary" type="button"
            onClick={() => window.location.reload()}>Full Page Reload</button>
        </div>
      </section>
    );
  }
}

export default ErrorBoundary;
