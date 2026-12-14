import type { Metadata } from 'next';
import { ThemeProvider } from '@/components/ThemeProvider';
import './globals.css';

const SITE_URL = 'https://veripago-pe.vercel.app';

export const metadata: Metadata = {
  metadataBase: new URL(SITE_URL),
  title: {
    default: 'VeriPago PE · Detecta capturas falsas de Yape y cuadra tu caja',
    template: '%s · VeriPago PE',
  },
  description:
    'Plataforma antifraude para comercios en Perú que venden por WhatsApp e Instagram. Cruza capturas de Yape, Plin, BCP, Interbank, BBVA y Scotiabank contra abonos reales sin pedir claves bancarias.',
  keywords: [
    'validar comprobantes yape',
    'detectar yape falso',
    'yape trucho tienda',
    'conciliacion pagos whatsapp peru',
    'cuadre de caja yape plin bcp',
    'antifraude transferencias peru',
  ],
  alternates: {
    canonical: '/',
  },
  openGraph: {
    type: 'website',
    locale: 'es_PE',
    url: SITE_URL,
    siteName: 'VeriPago PE',
    title: 'VeriPago PE · Bloquea capturas falsas de Yape y cuadra tu caja en segundos',
    description:
      'Cruza capturas de Yape, Plin, BCP, Interbank y BBVA contra abonos reales de solo lectura antes de despachar. Piloto gratis 14 días.',
  },
  twitter: {
    card: 'summary_large_image',
    title: 'VeriPago PE · Conciliación Antifraude para Ventas por WhatsApp e Instagram',
    description:
      'Bloquea comprobantes editados o reutilizados de Yape, Plin y bancos en Perú sin dar claves bancarias.',
  },
};

const THEME_INIT_SCRIPT = `(function(){try{var m=localStorage.getItem('veripago-theme');var d=m==='dark'||(m==='system'&&window.matchMedia('(prefers-color-scheme: dark)').matches);if(d){document.documentElement.classList.add('dark');}}catch(e){}})();`;

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="es-PE" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_INIT_SCRIPT }} />
      </head>
      <body className="min-h-screen bg-[var(--bg-canvas)] text-[var(--ink-primary)] antialiased">
        <ThemeProvider>{children}</ThemeProvider>
      </body>
    </html>
  );
}
