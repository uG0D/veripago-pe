import { test, expect } from '@playwright/test';

test.describe('VeriPago PE — Flujo E2E Completo en Navegador Real contra Supabase (ENT-06)', () => {
  test('onboarding, demo antifraude, bloqueo despacho, HITL lado a lado, conciliación diferida, cierre XLSX/CSV y auditoría', async ({
    page,
  }) => {
    const tag = Date.now().toString().slice(-6);
    const email = `e2e.${tag}@veripago.pe`;

    // 1. Onboarding de comercio en /register
    await page.goto('/register');
    await expect(page.getByText('Registrar Comercio (Perú · PEN)')).toBeVisible();

    await page.getByPlaceholder('Ej. Moda Urbana Lima SAC').fill(`Tienda E2E ${tag} SAC`);
    await page.getByPlaceholder('Ej. María López').fill('Admin E2E');
    await page.getByPlaceholder('admin@tutienda.pe').fill(email);
    await page.getByPlaceholder('••••••••').fill('E2ePassword2026!');
    await page.getByRole('button', { name: 'Crear Comercio y Entrar' }).click();

    await page.waitForURL('**/dashboard');
    await expect(page.getByText('Bandeja Operativa de Pedidos')).toBeVisible();
    await expect(page.getByText('Tiempo real')).toBeVisible();

    // 2. Cargar los 6 escenarios demo Perú sobre PostgreSQL (Supabase)
    await page.getByRole('button', { name: 'Cargar Escenarios Demo Perú' }).click();
    await expect(page.getByText(/6 escenarios realistas de Perú cargados/i)).toBeVisible({
      timeout: 45_000,
    });

    // Capturar el código IBK pendiente desde el mensaje de confirmación
    const toastText = (await page.getByText(/código IBK[A-Z0-9]+/i).textContent()) ?? '';
    const opMatch = toastText.match(/IBK[A-Z0-9]+/);
    expect(opMatch?.[0]).toBeTruthy();
    const pendingIbkCode = opMatch![0];

    // Verificar que el pedido de monto alterado (S/ 250 vs S/ 25) queda como Sospechoso (no falso Duplicado)
    const tamperedRow = page.locator('tr', { hasText: 'Marco Silva' });
    await expect(tamperedRow).toBeVisible();
    await expect(tamperedRow.getByText('Sospechoso')).toBeVisible();

    // Verificar que el pedido de fraude duplicado aparece en revisión y bloquea el despacho (RN-15)
    const dupRow = page.locator('tr', { hasText: 'Diego Estafador (Prueba)' });
    await expect(dupRow).toBeVisible();
    await dupRow.getByRole('button', { name: 'Despachar' }).click();
    await expect(page.getByText(/Despacho bloqueado.*DUPLICADO o SOSPECHOSO/i)).toBeVisible();

    // 3. Abrir Visor HITL Lado a Lado sobre el comprobante DUPLICADO y rechazarlo con motivo
    await dupRow.getByRole('button', { name: 'Revisar' }).click();
    await expect(page.getByText(/Visor de Auditoría Lado a Lado/i)).toBeVisible();
    await expect(page.getByText(/COLISIÓN CON COMPROBANTE ORIGINAL/i)).toBeVisible();
    await expect(page.getByText(/Traza del Motor Antifraude/i)).toBeVisible();

    await page.getByRole('button', { name: 'Rechazar' }).click();
    await expect(page.getByText(/Comprobante rechazado/i)).toBeVisible();
    // Cerrar drawer
    await page.locator('div.fixed button').first().click();

    // 4. Conciliación Diferida en Vivo: simular llegada del correo Interbank para el pago pendiente
    await page.getByRole('link', { name: 'Abonos y Extractos' }).click();
    await page.waitForURL('**/dashboard/movements');
    await expect(page.getByText('Simulador de Notificación Bancaria (Pruebas Perú)')).toBeVisible();

    await page.getByPlaceholder('N° Operación (ej. IBK...)').fill(pendingIbkCode);
    await page.getByRole('button', { name: /Simular Llegada de Correo y Conciliar Pendientes/i }).click();
    await expect(page.getByText(/Pagos diferidos verificados automáticamente: 1/i)).toBeVisible();

    // Probar también filtro antispoofing (RN-10)
    await page.locator('form select').first().selectOption('SPOOFED');
    await page.getByRole('button', { name: /Simular Llegada de Correo y Conciliar Pendientes/i }).click();
    await expect(page.getByText(/CUARENTENA por antispoofing/i)).toBeVisible();

    // 5. Verificar Cierre de Caja Cuadrado al Centavo y descargas reales CSV + XLSX
    await page.getByRole('link', { name: 'Cierre de Caja' }).click();
    await page.waitForURL('**/dashboard/cash-close');
    await expect(page.getByText('Caja Cuadrada al Centavo contra Banco')).toBeVisible();

    const csvHref = await page.getByRole('link', { name: 'Exportar CSV' }).getAttribute('href');
    const xlsxHref = await page.getByRole('link', { name: 'Exportar Excel (.xlsx)' }).getAttribute('href');
    expect(csvHref).toBeTruthy();
    expect(xlsxHref).toBeTruthy();

    const csvResp = await page.request.get(csvHref!);
    expect(csvResp.status()).toBe(200);
    expect(await csvResp.text()).toContain('Pedido,Cliente');

    const xlsxResp = await page.request.get(xlsxHref!);
    expect(xlsxResp.status()).toBe(200);
    const xlsxBytes = await xlsxResp.body();
    // Magic bytes PK.. de archivo ZIP/XLSX válido
    expect(xlsxBytes[0]).toBe(0x50);
    expect(xlsxBytes[1]).toBe(0x4b);

    // 6. Verificar Configuración, Casilla Inbound y Bitácora de Auditoría Inmutable
    await page.getByRole('link', { name: 'Configuración' }).click();
    await page.waitForURL('**/dashboard/settings');
    await expect(page.getByText(/abonos\.[a-f0-9]{16}@/i)).toBeVisible();
    await expect(page.getByText('Bitácora de Auditoría Inmutable (Append-Only)')).toBeVisible();
    await expect(page.getByText('RECEIPT_HITL_REJECT').first()).toBeVisible();
    await expect(page.getByText('CASH_CLOSE_EXPORTED_XLSX').first()).toBeVisible();
  });
});
