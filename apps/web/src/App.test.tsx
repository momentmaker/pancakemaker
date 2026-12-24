import { screen } from '@testing-library/react'
import { describe, it, expect, beforeEach } from 'vitest'
import { App } from './App'
import { setupTestDb, renderWithProviders } from './test-utils'

beforeEach(async () => {
  await setupTestDb()
})

describe('App routing', () => {
  it('renders dashboard at /', () => {
    renderWithProviders(<App />, '/')
    expect(screen.getByRole('heading', { level: 1 })).toBeInTheDocument()
  })

  it('renders personal route at /personal', () => {
    renderWithProviders(<App />, '/personal')
    expect(screen.getByRole('heading', { name: 'Personal' })).toBeInTheDocument()
  })

  it('renders business route at /business', () => {
    renderWithProviders(<App />, '/business')
    expect(screen.getByRole('heading', { name: 'Business' })).toBeInTheDocument()
  })

  it('renders settings at /settings', () => {
    renderWithProviders(<App />, '/settings')
    expect(screen.getByRole('heading', { name: 'Settings' })).toBeInTheDocument()
  })

  it('renders the AI activity at /settings/ai-activity', () => {
    renderWithProviders(<App />, '/settings/ai-activity')
    expect(screen.getByRole('heading', { name: 'AI activity' })).toBeInTheDocument()
  })

  it('renders the page for the receipts an AI read', () => {
    renderWithProviders(<App />, '/receipts/from-ai/batch-1')
    expect(
      screen.getByRole('heading', { name: 'Add the receipts your AI read' }),
    ).toBeInTheDocument()
  })

  it('renders a year in pancakes without the navigation around it', () => {
    renderWithProviders(<App />, '/year/2025/pancakes')
    expect(screen.getByRole('heading', { name: '2025 in pancakes' })).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: 'Dashboard' })).not.toBeInTheDocument()
  })

  it('renders login at /auth/login', () => {
    renderWithProviders(<App />, '/auth/login')
    expect(screen.getByText('Send Magic Link')).toBeInTheDocument()
  })

  it('renders navigation links', () => {
    renderWithProviders(<App />, '/')
    expect(screen.getByText('pancakemaker')).toBeInTheDocument()
    expect(screen.getAllByRole('link', { name: 'Dashboard' }).length).toBeGreaterThanOrEqual(1)
    expect(screen.getAllByRole('link', { name: 'Personal' }).length).toBeGreaterThanOrEqual(1)
    expect(screen.getAllByRole('link', { name: 'Business' }).length).toBeGreaterThanOrEqual(1)
    expect(screen.getAllByRole('link', { name: 'Settings' }).length).toBeGreaterThanOrEqual(1)
  })
})
