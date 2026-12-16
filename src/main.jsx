import React from 'react'
import ReactDOM from 'react-dom/client'
import RootRoute from './RootRoute.jsx'
import { brand } from './shared/brand.mjs'
import '@fontsource/ibm-plex-mono/latin-400.css'
import '@fontsource/ibm-plex-mono/latin-500.css'
import '@fontsource/ibm-plex-mono/latin-600.css'
import '@fontsource/ibm-plex-mono/latin-400-italic.css'
import './shared/index.css'
import './shared/theme.css'

const publicUrl = new URL('/', window.location.origin).href

document.title = brand.browserTitle
document.querySelector('link[rel="canonical"]')?.setAttribute('href', publicUrl)
document.querySelector('link[rel="icon"]')?.setAttribute('href', brand.logo.favicon)
const socialImage = new URL(brand.logo.socialImage, publicUrl).href
for (const [selector, value] of [
  ['meta[name="description"]', brand.description],
  ['meta[property="og:site_name"]', brand.name],
  ['meta[property="og:title"]', brand.browserTitle],
  ['meta[property="og:description"]', brand.description],
  ['meta[property="og:url"]', publicUrl],
  ['meta[property="og:image"]', socialImage],
  ['meta[property="og:image:alt"]', brand.logo.socialImageAlt],
  ['meta[name="twitter:url"]', publicUrl],
  ['meta[name="twitter:title"]', brand.browserTitle],
  ['meta[name="twitter:description"]', brand.description],
  ['meta[name="twitter:image"]', socialImage],
  ['meta[name="twitter:image:alt"]', brand.logo.socialImageAlt],
]) document.querySelector(selector)?.setAttribute('content', value)

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <RootRoute />
  </React.StrictMode>,
)
