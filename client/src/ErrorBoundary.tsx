import { Component, type ErrorInfo, type ReactNode } from 'react'

type Props = { children: ReactNode; fallback?: ReactNode }
type State = { hasError: boolean; error: Error | null }

export class ErrorBoundary extends Component<Props, State> {
  state: State = { hasError: false, error: null }

  static getDerivedStateFromError(error: Error): State {
    return { hasError: true, error }
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('SlotGo render error:', error, info.componentStack)
  }

  render() {
    if (!this.state.hasError) return this.props.children
    if (this.props.fallback) return this.props.fallback

    return (
      <main role="alert" style={{
        boxSizing: 'border-box',
        maxWidth: 640,
        margin: '72px auto',
        padding: 24,
        fontFamily: 'system-ui, sans-serif',
        textAlign: 'center',
      }}>
        <h1>Не удалось открыть страницу</h1>
        <p>Произошла ошибка интерфейса. Обновите страницу; если проблема повторится, обратитесь в поддержку.</p>
        <button
          type="button"
          onClick={() => window.location.reload()}
          style={{ padding: '10px 20px', cursor: 'pointer' }}
        >
          Обновить страницу
        </button>
      </main>
    )
  }
}
