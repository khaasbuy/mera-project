import { Component, type ErrorInfo, type ReactNode } from 'react';
import { AlertTriangle, RefreshCw } from 'lucide-react';

interface ErrorBoundaryProps {
  children: ReactNode;
}

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = {
    hasError: false,
    message: '',
  };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      message: error?.message || 'An unexpected rendering error occurred.',
    };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('[US Printings ERP] Unexpected UI error:', error, info.componentStack);
  }

  private handleReload = () => {
    window.location.reload();
  };

  private handleRecover = () => {
    this.setState({ hasError: false, message: '' });
  };

  render() {
    if (!this.state.hasError) {
      return this.props.children;
    }

    return (
      <div className="min-h-screen flex items-center justify-center p-6 bg-[#061024] text-white">
        <div className="w-full max-w-md rounded-2xl border border-[#3B82F6]/30 bg-[#0F1A3C] p-7 shadow-2xl text-center">
          <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-xl bg-rose-500/15 border border-rose-400/35 text-rose-300">
            <AlertTriangle className="h-6 w-6" />
          </div>
          <h1 className="text-[18px] font-bold text-white">Something went wrong</h1>
          <p className="mt-2 text-[13px] text-slate-300 leading-relaxed">
            Your business data is safely stored in SQLite. You can try returning to the screen or reload the application.
          </p>
          {this.state.message && (
            <div className="mt-4 rounded-lg bg-[#09142B] border border-[#1E3A8A]/60 px-3 py-2 text-left text-[12px] text-rose-200 break-words font-mono">
              {this.state.message}
            </div>
          )}
          <div className="mt-6 flex items-center justify-center gap-3">
            <button
              type="button"
              onClick={this.handleRecover}
              className="px-4 py-2 rounded-lg border border-slate-500/40 bg-[#172554] hover:bg-[#1E3A8A] text-[13px] font-medium text-slate-100 transition-colors cursor-pointer"
            >
              Try Again
            </button>
            <button
              type="button"
              onClick={this.handleReload}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#1D4ED8] hover:bg-[#2563EB] text-[13px] font-semibold text-white transition-colors cursor-pointer"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              Reload App
            </button>
          </div>
        </div>
      </div>
    );
  }
}
