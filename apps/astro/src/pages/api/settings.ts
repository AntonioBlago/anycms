import type { APIRoute } from 'astro';
import fs from 'fs/promises';
import path from 'path';
import { isValidSession } from '../../lib/session';

export const POST: APIRoute = async ({ request, cookies }) => {
  // Check authentication
  const sessionToken = cookies.get('admin-session');
  if (!isValidSession(sessionToken?.value)) {
    return new Response(JSON.stringify({ error: 'Unauthorized' }), {
      status: 401,
      headers: { 'Content-Type': 'application/json' }
    });
  }

  try {
    const settings = await request.json();
    
    // Update site-config.json
    const configPath = path.join(process.cwd(), 'public/data/settings/site-config.json');
    
    // Read current config
    const currentConfig = JSON.parse(await fs.readFile(configPath, 'utf-8'));
    
    // Update config with new settings
    const updatedConfig = {
      ...currentConfig,
      title: settings.siteName || currentConfig.title,
      description: settings.siteDescription || currentConfig.description,
      url: settings.siteUrl || currentConfig.url,
      gaId: settings.gaId || currentConfig.gaId || '',
      social: {
        twitter: settings.socialTwitter ? (settings.socialTwitter.startsWith('@') ? settings.socialTwitter : '@' + settings.socialTwitter) : currentConfig.social?.twitter || '',
        github: settings.socialGithub || currentConfig.social?.github || '',
        linkedin: settings.socialLinkedin || currentConfig.social?.linkedin || '',
        instagram: settings.socialInstagram ? (settings.socialInstagram.startsWith('@') ? settings.socialInstagram : '@' + settings.socialInstagram) : currentConfig.social?.instagram || '',
        youtube: settings.socialYoutube || currentConfig.social?.youtube || '',
        discord: settings.socialDiscord || currentConfig.social?.discord || ''
      },
      // ANYCMS PATCH: neutral defaults; the upstream ones advertised its own
      // waitlist with invented numbers.
      blogCTA: {
        enabled: settings.ctaEnabled || false,
        title: settings.ctaTitle || 'Subscribe for new articles',
        description: settings.ctaDescription || 'Get new articles by email as soon as they are published.',
        buttonText: settings.ctaButtonText || 'Subscribe',
        buttonUrl: settings.ctaButtonUrl || '/',
        secondaryText: settings.ctaSecondaryText || '',
        showStats: settings.ctaShowStats || false,
        stats: [
          {
            number: settings.ctaStat1Number || '',
            label: settings.ctaStat1Label || ''
          },
          {
            number: settings.ctaStat2Number || '',
            label: settings.ctaStat2Label || ''
          },
          {
            number: settings.ctaStat3Number || '',
            label: settings.ctaStat3Label || ''
          }
        ]
      }
    };
    
    // Save updated config
    await fs.writeFile(configPath, JSON.stringify(updatedConfig, null, 2));
    
    // Update SEO settings JSON
    const seoSettingsPath = path.join(process.cwd(), 'public/data/settings/seo-settings.json');
    const seoSettings = {
      sitemap: {
        enabled: settings.sitemapEnabled,
        priority: settings.sitemapPriority,
        changefreq: settings.sitemapChangefreq
      },
      schema: {
        enabled: true,
        organization: settings.siteName
      },
      meta: {
        keywords: settings.metaKeywords || ''
      }
    };
    
    await fs.writeFile(seoSettingsPath, JSON.stringify(seoSettings, null, 2));

    // ANYCMS PATCH: this used to overwrite src/data/site-config.ts and drop its
    // defaults. The JSON above is the only file the admin writes.
    return new Response(JSON.stringify({ success: true }), {
      status: 200,
      headers: {
        'Content-Type': 'application/json',
      },
    });
  } catch (error) {
    console.error('Error updating settings:', error);
    return new Response(JSON.stringify({ error: 'Failed to update settings' }), {
      status: 500,
      headers: {
        'Content-Type': 'application/json',
      },
    });
  }
};