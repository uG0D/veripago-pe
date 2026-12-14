import Link from 'next/link';
import {
  ArrowRight,
  Check,
  FileSpreadsheet,
  Lock,
  MailCheck,
  ScanLine,
  ShieldCheck,
  Users,
} from 'lucide-react';
import { BrandMark } from '@/components/BrandMark';
import { ThemeToggle } from '@/components/ThemeProvider';
import { InteractiveFraudSimulator, PilotLeadForm } from '@/components/LandingInteractive';

const SUPPORTED_ENTITIES = [
  { code: 'YAPE', dot: 'bg-[#742284] dark:bg-[#c084fc]', note: 'OCR + extracto CSV/Excel' },
  { code: 'PLIN', dot: 'bg-[#0891b2] dark:bg-[#22d3ee]', note: 'OCR + alertas bancarias' },
  { code: 'BCP', dot: 'bg-[#ea580c] dark:bg-[#fb923c]', note: 'Correos + CSV/XLSX' },
  { code: 'INTERBANK', dot: 'bg-[#16a34a] dark:bg-[#4ade80]', note: 'Correos + CSV/XLSX' },
  { code: 'BBVA', dot: 'bg-[#1d4ed8] dark:bg-[#60a5fa]', note: 'Correos + CSV/XLSX' },
  { code: 'SCOTIABANK', dot: 'bg-[#dc2626] dark:bg-[#f87171]', note: 'Correos + CSV/XLSX' },
];

const WORKFLOW_STEPS = [
  {
    step: '01',
    icon: ScanLine,
    title: 'Sube la captura del chat',
    body: 'Arrastra la captura de WhatsApp o Instagram al pedido. Nuestro motor de visión extrae monto, fecha, N° de operación, entidad y remitente en menos de 5 segundos.',
  },
  {
    step: '02',
    icon: MailCheck,
    title: 'Cruce contra abono real',
    body: 'Comparamos la captura contra tus alertas bancarias reales (reenvío automático gratuito desde Gmail o importación CSV/Excel de Yape). Jamás pedimos claves ni acceso a tu banca.',
  },
  {
    step: '03',
    icon: FileSpreadsheet,
    title: 'Bloquea fraudes y cierra caja',
    body: 'Si el monto fue editado o el comprobante ya se usó antes, el despacho se bloquea automáticamente. Al final del día exportas tu cierre cuadrado al centavo en Excel o CSV.',
  },
];

const SECURITY_PILLARS = [
  {
    title: 'Solo lectura · Cero claves bancarias',
    detail:
      'VeriPago nunca solicita contraseñas, tokens ni credenciales de tu banca por internet. Opera solo con correos de alerta bancaria o extractos descargados por ti.',
  },
  {
    title: 'Bloqueo 1:1 en base de datos',
    detail:
      'Cada abono bancario solo puede respaldar un comprobante. Detección automática por código de operación, huella SHA-256 exacta y similitud visual (pHash) para capturas recortadas.',
  },
  {
    title: 'Filtro antispoofing SPF / DKIM / DMARC',
    detail:
      'Si alguien intenta enviar un correo bancario falso a tu casilla, VeriPago lo manda a cuarentena y alerta al administrador sin conciliar ningún pedido.',
  },
  {
    title: 'Roles separados y bitácora inmutable',
    detail:
      'Tus vendedores suben pedidos y ven el semáforo (Verificado / Sospechoso / Duplicado). Solo el Administrador aprueba excepciones con registro auditable que nadie puede borrar.',
  },
];

const PRICING_TIERS = [
  {
    name: 'Piloto Fundador',
    price: 'S/ 0',
    period: 'por 14 días',
    highlight: false,
    description: 'Prueba VeriPago con tus ventas reales o con nuestra Demo Perú en 1 clic.',
    features: [
      'Hasta 250 comprobantes evaluados',
      'Extracción automática OCR (Yape, Plin, BCP, IBK, BBVA)',
      'Conector gratuito de correos bancarios desde Gmail',
      'Importación rápida de extractos CSV / Excel',
      'Cierre diario exportable en CSV y Excel (.xlsx)',
    ],
    ctaLabel: 'Crear cuenta gratis',
    ctaHref: '/register',
  },
  {
    name: 'Plan Emprendedor',
    price: 'S/ 79',
    period: '/ mes',
    highlight: true,
    badge: 'Más elegido en Perú',
    description: 'Ideal para tiendas de Instagram y WhatsApp con 10 a 40 ventas diarias.',
    features: [
      'Hasta 400 comprobantes verificados al mes',
      'Hasta 3 usuarios (Administrador + vendedores)',
      'Bloqueo automático de despachos sospechosos (RN-15)',
      'Visor de auditoría lado a lado y bitácora inmutable',
      'Soporte directo para ajustar parsers de tu banco',
    ],
    ctaLabel: 'Empezar 14 días gratis',
    ctaHref: '/register',
  },
  {
    name: 'Plan Negocio',
    price: 'S/ 149',
    period: '/ mes',
    highlight: false,
    description: 'Para distribuidoras y tiendas con alto volumen diario o múltiples vendedores.',
    features: [
      'Hasta 1,500 comprobantes verificados al mes',
      'Usuarios y cuentas receptoras ilimitadas',
      'Webhook HMAC-SHA256 para conectar tu bot o ERP',
      'Acompañamiento de configuración asistida',
      'Prioridad en nuevas integraciones bancarias',
    ],
    ctaLabel: 'Solicitar piloto negocio',
    ctaHref: '#piloto',
  },
];

const FAQS = [
  {
    q: '¿Tengo que darles la clave de mi BCP, Interbank o Yape?',
    a: 'Nunca. VeriPago funciona únicamente con información de solo lectura: correos de notificación bancaria (vía un script gratuito de 2 minutos en tu propio Gmail) o el extracto CSV/Excel que tú descargas.',
  },
  {
    q: '¿Cómo funciona con Yape si Yape mayormente avisa por celular?',
    a: 'Nuestro OCR lee las capturas de Yape al instante (monto, fecha, código de seguridad/operación y remitente) para atrapar duplicados al vuelo. Para cuadrar contra abonos reales de Yape, puedes importar en 10 segundos el reporte Excel/CSV que exportas desde Yape o vincular las alertas por correo de tu cuenta BCP/Yape Empresa.',
  },
  {
    q: '¿Qué pasa si un cliente manda un comprobante legítimo pero el correo del banco demora?',
    a: 'VeriPago lo marca como Pendiente de acreditación (no lo rechaza por error). En cuanto llega el correo real del banco o subes el extracto, la conciliación diferida lo cruza automáticamente y te avisa en tiempo real.',
  },
  {
    q: '¿Puedo probarlo antes de conectar mis correos reales?',
    a: 'Sí. Al crear tu cuenta gratis tienes un botón de "Cargar Escenarios Demo Perú" que simula un pago Yape válido, un BCP con monto alterado (S/ 250 vs S/ 25), un Plin duplicado bloqueado y un Interbank diferido para que veas todo en acción en 30 segundos.',
  },
];

export default function HomePage() {
  return (
    <div className="min-h-screen bg-[var(--bg-canvas)] text-[var(--ink-primary)]">
      {/* Navbar sticky minimalista */}
      <header className="sticky top-0 z-30 border-b border-[var(--border)] bg-[var(--bg-canvas)]/90 backdrop-blur-md">
        <div className="mx-auto flex h-14 max-w-6xl items-center justify-between px-4 sm:px-6">
          <Link href="/" className="flex items-center gap-2.5">
            <BrandMark size={24} />
            <span className="text-sm font-semibold tracking-tight text-[var(--ink-primary)]">
              VeriPago
            </span>
            <span className="hidden rounded border border-[var(--border)] bg-[var(--bg-surface)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--ink-muted)] sm:inline-block">
              PE · PEN
            </span>
          </Link>

          <nav className="hidden items-center gap-6 text-xs font-medium text-[var(--ink-secondary)] md:flex">
            <a href="#como-funciona" className="transition hover:text-[var(--ink-primary)]">
              Cómo funciona
            </a>
            <a href="#seguridad" className="transition hover:text-[var(--ink-primary)]">
              Seguridad
            </a>
            <a href="#planes" className="transition hover:text-[var(--ink-primary)]">
              Planes
            </a>
            <a href="#piloto" className="transition hover:text-[var(--ink-primary)]">
              Piloto asistido
            </a>
          </nav>

          <div className="flex items-center gap-2">
            <ThemeToggle compact />
            <Link
              href="/login"
              className="rounded-md px-3 py-1.5 text-xs font-medium text-[var(--ink-secondary)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
            >
              Iniciar sesión
            </Link>
            <Link
              href="/register"
              className="vp-btn-primary inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium"
            >
              Probar gratis
              <ArrowRight className="h-3.5 w-3.5" />
            </Link>
          </div>
        </div>
      </header>

      <main>
        {/* Hero editorial 12 columnas */}
        <section className="border-b border-[var(--border)]">
          <div className="mx-auto grid max-w-6xl items-center gap-10 px-4 py-14 sm:px-6 lg:grid-cols-12 lg:gap-12 lg:py-20">
            <div className="space-y-6 lg:col-span-6">
              <div className="inline-flex items-center gap-2 rounded-full border border-[var(--border)] bg-[var(--bg-surface)] px-3 py-1 text-[11px] font-medium text-[var(--ink-secondary)]">
                <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
                Conciliación antifraude para ventas por WhatsApp e Instagram en Perú
              </div>

              <h1 className="text-3xl font-semibold leading-[1.1] tracking-[-0.03em] text-[var(--ink-primary)] sm:text-4xl lg:text-[42px]">
                Bloquea capturas falsas de Yape y cuadra tu caja en segundos.
              </h1>

              <p className="max-w-xl text-sm leading-relaxed text-[var(--ink-secondary)] sm:text-base">
                VeriPago cruza automáticamente las capturas que envían tus clientes por chat contra
                tus abonos reales de Yape, Plin, BCP, Interbank, BBVA y Scotiabank antes de liberar
                el despacho.
              </p>

              <div className="flex flex-wrap items-center gap-3 pt-1">
                <Link
                  href="/register"
                  className="vp-btn-primary inline-flex items-center gap-2 rounded-md px-5 py-2.5 text-sm font-medium"
                >
                  Crear cuenta piloto gratis
                  <ArrowRight className="h-4 w-4" />
                </Link>
                <a
                  href="#piloto"
                  className="vp-btn-secondary inline-flex items-center gap-2 rounded-md px-5 py-2.5 text-sm font-medium"
                >
                  Solicitar activación asistida
                </a>
              </div>

              <div className="grid grid-cols-3 gap-4 border-t border-[var(--border)] pt-6 text-xs">
                <div>
                  <div className="font-semibold text-[var(--ink-primary)]">0 claves</div>
                  <div className="mt-0.5 text-[11px] text-[var(--ink-muted)]">
                    Solo lectura de alertas y extractos
                  </div>
                </div>
                <div>
                  <div className="font-semibold text-[var(--ink-primary)]">100% duplicados</div>
                  <div className="mt-0.5 text-[11px] text-[var(--ink-muted)]">
                    Bloqueo antes del despacho
                  </div>
                </div>
                <div>
                  <div className="font-semibold text-[var(--ink-primary)]">14 días S/ 0</div>
                  <div className="mt-0.5 text-[11px] text-[var(--ink-muted)]">
                    Sin tarjeta · Demo en 30 s
                  </div>
                </div>
              </div>
            </div>

            <div className="lg:col-span-6">
              <InteractiveFraudSimulator />
            </div>
          </div>
        </section>

        {/* Barra de entidades soportadas en Perú */}
        <section className="border-b border-[var(--border)] bg-[var(--bg-rail)]">
          <div className="mx-auto max-w-6xl px-4 py-6 sm:px-6">
            <div className="flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
              <div className="font-mono text-[11px] uppercase tracking-wider text-[var(--ink-muted)]">
                Compatible con cobros en Perú (PEN)
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {SUPPORTED_ENTITIES.map((ent) => (
                  <div
                    key={ent.code}
                    className="inline-flex items-center gap-2 rounded-md border border-[var(--border)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-xs"
                  >
                    <span className={`h-2 w-2 rounded-full ${ent.dot}`} />
                    <span className="font-mono text-[11px] font-semibold text-[var(--ink-primary)]">
                      {ent.code}
                    </span>
                    <span className="hidden text-[11px] text-[var(--ink-muted)] xl:inline">
                      · {ent.note}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </section>

        {/* Cómo funciona (tira unificada de 3 columnas con hairlines) */}
        <section id="como-funciona" className="border-b border-[var(--border)]">
          <div className="mx-auto max-w-6xl px-4 py-16 sm:px-6">
            <div className="max-w-2xl space-y-2">
              <div className="font-mono text-[11px] uppercase tracking-wider text-[var(--accent)]">
                Flujo operativo diario
              </div>
              <h2 className="text-2xl font-semibold tracking-tight text-[var(--ink-primary)] sm:text-3xl">
                De 2 horas cuadrando capturas en Excel a validación automática por pedido.
              </h2>
              <p className="text-sm text-[var(--ink-secondary)]">
                Tus clientes siguen pagando exactamente igual por WhatsApp o Instagram. No tienen
                que instalar nada ni cambiar su forma de compra.
              </p>
            </div>

            <div className="mt-10 grid divide-y divide-[var(--border)] overflow-hidden rounded-lg border border-[var(--border)] bg-[var(--bg-surface)] md:grid-cols-3 md:divide-x md:divide-y-0">
              {WORKFLOW_STEPS.map((item) => {
                const Icon = item.icon;
                return (
                  <div key={item.step} className="space-y-3 p-6">
                    <div className="flex items-center justify-between">
                      <span className="font-mono text-xs font-semibold text-[var(--ink-muted)]">
                        PASO {item.step}
                      </span>
                      <Icon className="h-4 w-4 text-[var(--accent)]" />
                    </div>
                    <h3 className="text-base font-semibold text-[var(--ink-primary)]">
                      {item.title}
                    </h3>
                    <p className="text-xs leading-relaxed text-[var(--ink-secondary)]">
                      {item.body}
                    </p>
                  </div>
                );
              })}
            </div>
          </div>
        </section>

        {/* Seguridad y Arquitectura Antifraude */}
        <section id="seguridad" className="border-b border-[var(--border)] bg-[var(--bg-rail)]">
          <div className="mx-auto max-w-6xl px-4 py-16 sm:px-6">
            <div className="grid gap-10 lg:grid-cols-12">
              <div className="space-y-4 lg:col-span-4">
                <div className="inline-flex items-center gap-1.5 font-mono text-[11px] uppercase tracking-wider text-[var(--accent)]">
                  <ShieldCheck className="h-3.5 w-3.5" />
                  Arquitectura antifraude
                </div>
                <h2 className="text-2xl font-semibold tracking-tight text-[var(--ink-primary)]">
                  Diseñado para que ninguna captura editada pase al despacho.
                </h2>
                <p className="text-sm leading-relaxed text-[var(--ink-secondary)]">
                  VeriPago jamás aprueba un pago solo por lo que dice una imagen. La regla central
                  exige evidencia real acreditada en la cuenta de tu comercio.
                </p>
                <div className="flex items-center gap-4 pt-2 text-xs text-[var(--ink-secondary)]">
                  <span className="inline-flex items-center gap-1.5">
                    <Lock className="h-3.5 w-3.5 text-[var(--accent)]" />
                    Aislamiento RLS
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <Users className="h-3.5 w-3.5 text-[var(--accent)]" />
                    Admin + Operador
                  </span>
                </div>
              </div>

              <div className="grid gap-px overflow-hidden rounded-lg border border-[var(--border)] bg-[var(--border)] sm:grid-cols-2 lg:col-span-8">
                {SECURITY_PILLARS.map((pillar) => (
                  <div key={pillar.title} className="space-y-2 bg-[var(--bg-surface)] p-5">
                    <h3 className="text-sm font-semibold text-[var(--ink-primary)]">
                      {pillar.title}
                    </h3>
                    <p className="text-xs leading-relaxed text-[var(--ink-secondary)]">
                      {pillar.detail}
                    </p>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </section>

        {/* Planes en Soles */}
        <section id="planes" className="border-b border-[var(--border)]">
          <div className="mx-auto max-w-6xl px-4 py-16 sm:px-6">
            <div className="flex flex-col justify-between gap-4 md:flex-row md:items-end">
              <div className="max-w-xl space-y-2">
                <div className="font-mono text-[11px] uppercase tracking-wider text-[var(--accent)]">
                  Precios transparentes en Soles
                </div>
                <h2 className="text-2xl font-semibold tracking-tight text-[var(--ink-primary)] sm:text-3xl">
                  Con frenar una sola captura falsa al mes, se paga solo.
                </h2>
              </div>
              <p className="text-xs text-[var(--ink-secondary)]">
                Empieza sin tarjeta y cancela cuando quieras.
              </p>
            </div>

            <div className="mt-10 grid gap-6 lg:grid-cols-3">
              {PRICING_TIERS.map((tier) => (
                <div
                  key={tier.name}
                  className={`flex flex-col justify-between rounded-lg border p-6 ${
                    tier.highlight
                      ? 'border-[var(--accent)] bg-[var(--bg-surface)] ring-1 ring-[var(--accent)]/20'
                      : 'border-[var(--border)] bg-[var(--bg-surface)]'
                  }`}
                >
                  <div className="space-y-4">
                    <div className="flex items-center justify-between gap-2">
                      <h3 className="text-base font-semibold text-[var(--ink-primary)]">
                        {tier.name}
                      </h3>
                      {tier.badge && (
                        <span className="rounded-full border border-[var(--accent)]/30 bg-[var(--accent-soft)] px-2.5 py-0.5 text-[10px] font-medium text-[var(--accent)]">
                          {tier.badge}
                        </span>
                      )}
                    </div>

                    <div className="flex items-baseline gap-1.5">
                      <span className="tabular-nums text-3xl font-semibold tracking-tight text-[var(--ink-primary)]">
                        {tier.price}
                      </span>
                      <span className="text-xs text-[var(--ink-muted)]">{tier.period}</span>
                    </div>

                    <p className="text-xs leading-relaxed text-[var(--ink-secondary)]">
                      {tier.description}
                    </p>

                    <ul className="space-y-2.5 border-t border-[var(--border)] pt-4 text-xs text-[var(--ink-secondary)]">
                      {tier.features.map((feat) => (
                        <li key={feat} className="flex items-start gap-2">
                          <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
                          <span>{feat}</span>
                        </li>
                      ))}
                    </ul>
                  </div>

                  <div className="mt-6 pt-2">
                    {tier.ctaHref.startsWith('#') ? (
                      <a
                        href={tier.ctaHref}
                        className="vp-btn-secondary flex w-full items-center justify-center gap-2 rounded-md py-2.5 text-xs font-medium"
                      >
                        {tier.ctaLabel}
                        <ArrowRight className="h-3.5 w-3.5" />
                      </a>
                    ) : (
                      <Link
                        href={tier.ctaHref}
                        className={`flex w-full items-center justify-center gap-2 rounded-md py-2.5 text-xs font-medium ${
                          tier.highlight ? 'vp-btn-primary' : 'vp-btn-secondary'
                        }`}
                      >
                        {tier.ctaLabel}
                        <ArrowRight className="h-3.5 w-3.5" />
                      </Link>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* Captación de Piloto Asistido (sin exponer datos personales) */}
        <section id="piloto" className="border-b border-[var(--border)] bg-[var(--bg-rail)]">
          <div className="mx-auto grid max-w-6xl gap-10 px-4 py-16 sm:px-6 lg:grid-cols-12">
            <div className="space-y-4 lg:col-span-5">
              <div className="font-mono text-[11px] uppercase tracking-wider text-[var(--accent)]">
                Programa Piloto Perú · Cupos abiertos
              </div>
              <h2 className="text-2xl font-semibold tracking-tight text-[var(--ink-primary)] sm:text-3xl">
                ¿Quieres que te dejemos VeriPago configurado para tu tienda?
              </h2>
              <p className="text-sm leading-relaxed text-[var(--ink-secondary)]">
                Déjanos el canal comercial de tu tienda y te ayudamos a conectar tus alertas
                bancarias y validar tus primeros pedidos en menos de 10 minutos, sin compromiso.
              </p>

              <div className="space-y-3 border-t border-[var(--border)] pt-5 text-xs text-[var(--ink-secondary)]">
                <div className="flex items-start gap-2.5">
                  <Check className="mt-0.5 h-4 w-4 shrink-0 text-[var(--accent)]" />
                  <span>
                    <strong className="text-[var(--ink-primary)]">14 días totalmente gratis</strong>{' '}
                    para medir cuánto tiempo ahorras en tu cierre de caja real.
                  </span>
                </div>
                <div className="flex items-start gap-2.5">
                  <Check className="mt-0.5 h-4 w-4 shrink-0 text-[var(--accent)]" />
                  <span>
                    <strong className="text-[var(--ink-primary)]">Ajuste a tus bancos:</strong> si
                    recibes correos de una plantilla específica, la afinamos contigo.
                  </span>
                </div>
                <div className="flex items-start gap-2.5">
                  <Check className="mt-0.5 h-4 w-4 shrink-0 text-[var(--accent)]" />
                  <span>
                    <strong className="text-[var(--ink-primary)]">Autoservicio inmediato:</strong>{' '}
                    también puedes{' '}
                    <Link
                      href="/register"
                      className="font-medium text-[var(--accent)] underline-offset-4 hover:underline"
                    >
                      crear tu cuenta ahora mismo
                    </Link>{' '}
                    y cargar la Demo Perú en 1 clic.
                  </span>
                </div>
              </div>
            </div>

            <div className="lg:col-span-7">
              <PilotLeadForm />
            </div>
          </div>
        </section>

        {/* Preguntas Frecuentes */}
        <section className="border-b border-[var(--border)]">
          <div className="mx-auto max-w-6xl px-4 py-16 sm:px-6">
            <div className="max-w-xl space-y-2">
              <div className="font-mono text-[11px] uppercase tracking-wider text-[var(--ink-muted)]">
                Preguntas frecuentes
              </div>
              <h2 className="text-2xl font-semibold tracking-tight text-[var(--ink-primary)]">
                Dudas comunes antes de empezar
              </h2>
            </div>

            <div className="mt-8 grid gap-px overflow-hidden rounded-lg border border-[var(--border)] bg-[var(--border)] md:grid-cols-2">
              {FAQS.map((item) => (
                <div key={item.q} className="space-y-2 bg-[var(--bg-surface)] p-6">
                  <h3 className="text-sm font-semibold text-[var(--ink-primary)]">{item.q}</h3>
                  <p className="text-xs leading-relaxed text-[var(--ink-secondary)]">{item.a}</p>
                </div>
              ))}
            </div>
          </div>
        </section>
      </main>

      {/* Footer limpio */}
      <footer className="bg-[var(--bg-canvas)]">
        <div className="mx-auto flex max-w-6xl flex-col items-start justify-between gap-4 px-4 py-8 text-xs text-[var(--ink-muted)] sm:flex-row sm:items-center sm:px-6">
          <div className="flex items-center gap-2.5">
            <BrandMark size={20} />
            <span className="font-medium text-[var(--ink-primary)]">VeriPago PE</span>
            <span>· Conciliación antifraude · America/Lima (PEN)</span>
          </div>
          <div className="flex flex-wrap items-center gap-5">
            <a href="#seguridad" className="hover:text-[var(--ink-primary)]">
              Seguridad
            </a>
            <a href="#planes" className="hover:text-[var(--ink-primary)]">
              Planes
            </a>
            <Link href="/login" className="hover:text-[var(--ink-primary)]">
              Iniciar sesión
            </Link>
            <Link href="/register" className="font-medium text-[var(--accent)] hover:underline">
              Crear cuenta piloto
            </Link>
          </div>
        </div>
      </footer>
    </div>
  );
}
