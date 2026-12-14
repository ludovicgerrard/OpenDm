import React from 'react'
import ReactDOM from 'react-dom/client'
import { createHashRouter, Navigate, RouterProvider } from 'react-router-dom'
import './index.css'
import App from './App'
import Home from './pages/Home'
import SettingsPage from './pages/Settings'

// Tauri serves from a custom protocol: hash routing avoids 404 on reload (MIGRATE Phase 1 step 7).
// The former /new page merged into Home (BatchSection on top of the downloads
// list); the route stays as a redirect so old bookmarks land on Home.
const router = createHashRouter([{ path: '/', element: <App />, children: [
  { index: true, element: <Home /> }, { path: 'new', element: <Navigate to="/" replace /> }, { path: 'settings', element: <SettingsPage /> },
] }])
ReactDOM.createRoot(document.getElementById('root')!).render(<React.StrictMode><RouterProvider router={router} /></React.StrictMode>)
