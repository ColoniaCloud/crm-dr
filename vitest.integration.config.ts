import { defineConfig } from "vitest/config";
import path from "node:path";

/**
 * Pruebas de integración: llaman a las rutas reales contra una base MariaDB
 * descartable. Van aparte para que `npm test` siga corriendo sin base.
 *
 *   TEST_DATABASE_URL=mysql://usuario:clave@127.0.0.1:3399/crm_test npm run test:integration
 */
export default defineConfig({
  resolve: {
    alias: { "@": path.resolve(__dirname, "src") },
  },
  test: {
    environment: "node",
    include: ["src/**/*.itest.ts"],
    setupFiles: ["src/lib/__tests__/integration/setup.ts"],
    // Todas las pruebas comparten una base: en paralelo se pisan los bloqueos.
    fileParallelism: false,
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
});
