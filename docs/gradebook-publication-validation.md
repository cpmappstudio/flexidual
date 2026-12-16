# Publicación de cortes y definitiva: validación

Verificado el 11 de diciembre de 2026. Backend desplegado exclusivamente en
Convex de desarrollo `bright-bat-393`; frontend local en `localhost:3000`.
No se modificó producción ni se añadieron dependencias.

## Pruebas automatizadas

- Servidor: 1.079 pruebas en 59 archivos, incluidas 33 de publicación de cortes,
  consulta estudiantil, notificaciones y definitiva.
- Componentes: suite completa de 1.596 pruebas en 147 archivos, más ocho pruebas
  posteriores de confirmación de correcciones y navegación de avisos. Se
  repitieron 72 pruebas de los componentes afectados después de ajustar los
  textos en los tres idiomas y la reapertura desde la campana.
- Unitarias: 297 pruebas.
- TypeScript, ESLint, formato y `git diff --check` sin errores.
- Compilación de Next.js con webpack completada. El primer intento compiló y
  comprobó tipos, pero terminó con un aviso de seguridad de la versión instalada;
  la repetición terminó correctamente. No se actualizaron dependencias.

Los casos de servidor cubren pendientes frente a cero, actividades no asignadas,
borradores válidos y entregas reemplazadas, quizzes incompletos o no disponibles,
herencia institucional y personalización del curso, cambios concurrentes,
permisos revocados, matrícula antigua y migrada, reintentos y trabajos obsoletos,
presupuesto de lectura y reanudación a mitad de estudiante. La definitiva se
verifica con 31 estudiantes y nueve cortes, y conserva el historial de resultados
y configuración tras correcciones.

## Chrome con sesiones reales

Se creó un curso aislado `GRADEBOOK PUBLICATION AUDIT`, con tres cortes de
30/30/40 y una columna manual por corte. Las sesiones docente y estudiantil usan
Clerk de prueba y consultas reales a Convex. El navegador bloquea solicitudes al
dominio y al despliegue de producción.

1. Una nota pendiente bloquea todo el corte y muestra la evaluación pendiente.
2. La confirmación usa el diálogo de la aplicación, sin ventanas nativas.
3. Las tres publicaciones muestran al estudiante sus actividades y comentarios,
   incluso después de recargar; se generan tres avisos de corte y uno de definitiva.
4. Las notas 80, 50 y 100 producen una definitiva de 79/100 antes de terminar el
   periodo, usando los porcentajes configurados.
5. La consulta docente muestra la definitiva. Corregir el último corte exige
   confirmar su impacto en la definitiva y actualiza el resultado a 59/100.
6. Las vistas de escritorio y móvil se revisaron mediante capturas; no hubo
   desbordamiento horizontal de página, errores JavaScript ni solicitudes a producción.
7. Salir de Gradebook limpia el enlace del corte. Pulsar después un aviso real de
   la campana vuelve a abrir las calificaciones oficiales, incluso en el mismo curso.

Las evidencias y la fixture están en
`scripts/data/gradebook-publication-20261211/`, excluido de Git. Se conserva el
curso con su historial para revisión; se eliminaron los currículos de prueba
creados sin curso durante la preparación.

## Límites

No es una prueba de carga ni de todos los navegadores. La incorporación tardía de
un estudiante sin resultados oficiales en cortes anteriores bloquea la definitiva;
no se inventa un historial. La actualización de seguridad de Next.js queda fuera
de esta implementación.

## Revisión de UX del flujo

Se verificó la revisión posterior de jerarquía y estados en el mismo entorno de
desarrollo, con un curso aislado `GRADEBOOK UX AUDIT`.

- Servidor: suite completa de 1.086 pruebas; 40 corresponden al dominio de
  publicación. Incluye el contrato real de `classes.get` después de preparar
  notas, estados basados en cambios reales, backfill idempotente y permisos de reintento.
- Componentes: suite completa de 1.612 pruebas y repetición de las 62 pruebas de
  los componentes afectados después de los ajustes finales.
- TypeScript, ESLint y formato comprobados; compilación completa con webpack.
- Chrome: pendientes → editor compartido → revisión actualizada → publicación
  con una sola acción final. No aparece un segundo diálogo de confirmación.
- La consulta de definitiva permanece oculta hasta la primera publicación oficial,
  utiliza el área del curso y vuelve a la tabla sin perder el corte seleccionado.
- Una corrección marca cambios pendientes, exige «Actualizar corte y definitiva»,
  recalcula 79/100 a 59/100 y elimina la marca al publicar. Se conserva el acceso
  estudiantil y no se modifica producción.
- Capturas de escritorio y móvil revisadas sin desbordamiento horizontal de página;
  no hubo errores JavaScript en el recorrido final.

Las nuevas evidencias están en `scripts/data/gradebook-ux-20261211/`, excluido de
Git. El índice de publicaciones existentes se reconstruyó en desarrollo. Las
marcas de revisión se guardan en metadatos internos del Gradebook, sin cambiar
el contrato público del curso.
