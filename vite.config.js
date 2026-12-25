import { defineConfig } from 'vite';

// Link-preview tags (og:image, og:url) need an absolute origin, but the repository keeps no
// deployed address in it. Vercel hands every build the project's production domain; anywhere
// else we fall back to the address the dev / preview server itself runs on.
const PROD_URL = process.env.VERCEL_PROJECT_PRODUCTION_URL || process.env.VERCEL_URL;
const SITE_URL = PROD_URL ? `https://${PROD_URL}` : 'http://localhost:5200';

const siteUrl = () => ({
  name: 'riptide-site-url',
  transformIndexHtml: (html) => html.replaceAll('%SITE_URL%', SITE_URL),
});

export default defineConfig({
  plugins: [siteUrl()],
});
