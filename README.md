# Cindy — Reto Tom Holland (PWA local)

Aplicación web instalable (PWA) minimalista, offline y 100% local para contabilizar el entrenamiento **Cindy**:

- **5 Dominadas** (rojo)
- **10 Flexiones** (azul)
- **15 Sentadillas** (verde)
- Todas las rondas posibles en **20 minutos** (también podés elegir 10, 15 o 25 min).

Todos tus datos se guardan en el `localStorage` de tu teléfono (no usa servidor, cuentas ni base de datos remota).

## Funciones principales

- Pantalla completa con **toque en cualquier parte** (con antirebote para evitar dobles toques).
- Código de color distinto por ejercicio + cronómetro de la serie actual + botón **Deshacer**.
- Cuenta regresiva `3-2-1`, sonido (Web Audio API), vibración y pantalla siempre encendida (*Wake Lock*).
- Carga rápida de **repeticiones parciales** al terminar el tiempo.
- Resumen ronda por ronda, tiempos promedio por ejercicio y marca de **Nuevo Récord**.
- **Gráficos de evolución** (repeticiones totales y tiempo promedio por serie) + respaldo/restauración en JSON.

## Cómo subirla a GitHub Pages e instalarla en el celu

1. Creá un repositorio nuevo en GitHub (público o privado según tu plan; en cuenta gratuita debe ser **público** para GitHub Pages).
2. Subí todos los archivos de esta carpeta (`index.html`, `styles.css`, `app.js`, `manifest.json`, `sw.js` y la carpeta `icons/`).
3. En GitHub, andá a **Settings → Pages**.
4. En **Build and deployment → Source**, elegí **Deploy from a branch**.
5. Seleccioná la rama `main` y la carpeta `/ (root)`, y tocá **Save**.
6. Esperá ~1 minuto y abrí la URL que te da GitHub (`https://TU-USUARIO.github.io/TU-REPO/`) desde **Chrome en el teléfono**.
7. Tocá el menú **⋮** de Chrome → **Instalar aplicación** (o **Agregar a la pantalla principal**).

Después de instalarla la primera vez, funciona completamente offline.
