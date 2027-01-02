import React from "react";

interface State {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends React.Component<{ children: React.ReactNode }, State> {
  state: State = { hasError: false, message: "" };

  static getDerivedStateFromError(error: Error): State {
    return { hasError: true, message: error?.message || String(error) };
  }

  componentDidCatch(error: Error) {
    console.error("UI ErrorBoundary caught:", error);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="flex h-screen flex-col items-center justify-center gap-3 bg-[#FAFAFA] p-6 text-center text-[#09090B]">
          <div className="w-full max-w-md rounded-xl border border-[#E4E4E7] bg-white p-6 shadow-sm">
            <h2 className="text-base font-bold text-[#E11D48]">界面出现异常，已自动拦截防白屏</h2>
            <p className="mt-2 break-all rounded-lg bg-[#F4F4F5] p-3 font-mono text-xs text-[#52525B]">
              {this.state.message}
            </p>
            <div className="mt-4 flex items-center justify-center gap-2">
              <button
                type="button"
                onClick={() => this.setState({ hasError: false, message: "" })}
                className="rounded-lg bg-[#18181B] px-4 py-2 text-xs font-semibold text-white transition active:scale-[0.97] hover:bg-[#27272A]"
              >
                尝试恢复
              </button>
              <button
                type="button"
                onClick={() => window.location.reload()}
                className="rounded-lg border border-[#E4E4E7] bg-white px-4 py-2 text-xs font-semibold text-[#09090B] transition active:scale-[0.97] hover:bg-[#F4F4F5]"
              >
                重载界面
              </button>
            </div>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
