/**
 * Identidad visual única (Fase 5 del plan (b)).
 *
 * UN solo estilo para la acción principal en todo el juego: el mismo botón
 * reconocible en el menú («¡JUGAR YA!» / «Siguiente» / «¡A CORRER!»), en la
 * selección de coche («¡SALIR A PISTA Y TRAZAR!»), al empezar la carrera
 * («¡COMENZAR LA CARRERA!»), en resultados («OTRA VEZ») y en el hub online
 * («Crear Sala Online Nueva» / «Iniciar GP Online»).
 *
 * Gradiente elegido: ámbar 400 → esmeralda 400 (hover: 300 → 300) con texto
 * slate-950. Encaja con la marca actual: fondo #020617 (slate-950) y los dos
 * acentos que ya dominaban la portada (el ámbar de los trofeos/estrellas y el
 * esmeralda de «a correr»); es cálido, de «semáforo en verde», y se distingue
 * de los secundarios (slate, cian del online, rosa del compartir).
 *
 * Solo lleva el gradiente y el color de texto: cada botón conserva sus
 * clases de tamaño, forma y comportamiento.
 */
export const PRIMARY_CTA_CLASS =
  'bg-gradient-to-r from-amber-400 to-emerald-400 hover:from-amber-300 hover:to-emerald-300 text-slate-950';
