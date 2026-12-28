# Draw Race

Juego de carreras diferente: no conduces con un volante, **dibujas la trayectoria de tu coche y marcas su velocidad** con el dedo, y el coche corre exactamente por donde tú has trazado. Si tu línea es buena, ganas; si no, te sales en la primera curva.

**Jugar: [draw-race.up.railway.app](https://draw-race.up.railway.app)**

## Qué hace

- Circuitos que se corren dibujando: trazo y velocidad se convierten en la conducción.
- Modos contra el crono y contra la IA, y multijugador local por turnos (2-4 jugadores).
- Sistema de estrellas (1-3) por circuito, con desbloqueos ligados a tu nivel.
- Retos compartibles con enlace y coche fantasma: corre contra la marca de un amigo.
- Reto del día y tarjeta de resultado lista para compartir.

## Stack

React 19 + TypeScript + Vite · Three.js (React Three Fiber) para los circuitos · Tailwind CSS 4 · Capacitor (Android) · Vitest para la lógica de carrera.

## Desarrollo

```bash
npm install
npm run dev
```

## Estado

Jugable en web y verificado en móvil; la versión de Android se genera con Capacitor y está en preparación para Google Play.
