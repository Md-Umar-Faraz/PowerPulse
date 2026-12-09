import React from 'react'
import { ErrorBanner } from './Feedback'

interface RouteErrorBoundaryState {
  hasError: boolean
  message: string
}

export class RouteErrorBoundary extends React.Component<
  { children: React.ReactNode },
  RouteErrorBoundaryState
> {
  constructor(props: { children: React.ReactNode }) {
    super(props)
    this.state = { hasError: false, message: '' }
  }

  static getDerivedStateFromError(error: Error): RouteErrorBoundaryState {
    return {
      hasError: true,
      message: error.message || 'Failed to load this view.',
    }
  }

  handleReload = () => {
    this.setState({ hasError: false, message: '' })
    window.location.reload()
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="mx-auto max-w-2xl py-8">
          <ErrorBanner
            title="Unable to render page"
            message={this.state.message}
            onRetry={this.handleReload}
          />
        </div>
      )
    }
    return this.props.children
  }
}
