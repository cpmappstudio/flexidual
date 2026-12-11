# Traspaso de calificaciones y Gradebook

## Estado de la rama

`handoff/grading-notes` reúne el trabajo local recuperado del hilo Grading y las
mejoras de `main` hasta `f634bdf`, incluidas las imágenes de quizzes y la
conservación de la conexión del aula al resolver un quiz. No se reemplazó ese
trabajo con una versión anterior.

Es una entrega para continuar el desarrollo, no una publicación en producción.
Los servidores locales se dejaron detenidos.

## Qué está implementado

- Ponderaciones institucionales y personalización por curso, con categorías
  propias, validación compartida y control de versiones.
- Agrupadores del periodo académico, fechas y pesos, con asociación de
  assignments y quizzes y protección de referencias existentes.
- Pestaña docente Gradebook: selección de agrupador, estudiantes paginados,
  actividades, puntajes, comentarios y total ponderado del agrupador.
- Encabezados agrupados y bordes de la tabla, fecha `Due` sin hora y badge de
  categoría. Los cambios visuales específicos se limitan al Gradebook.
- Apertura de la revisión desde la celda de puntaje mediante
  `CourseTaskTeacherReview`, el mismo punto de entrada de `Review`.
- Pruebas de cálculo, permisos, grupos, límites de lectura, tabla y editores.

Las reglas y límites están en [ponderaciones](grading-weights.md) y
[agrupadores académicos](academic-period-groups.md).

## Puntos de entrada

| Área                       | Archivos                                                                                                                                                           |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Navegación del curso       | `app/[locale]/[orgSlug]/classes/[classId]/page.tsx`                                                                                                                |
| Tabla y revisión           | `components/teaching/classes/course-gradebook.tsx`, `course-task-detail.tsx`                                                                                       |
| Lectura docente autorizada | `convex/courseGradebook.ts`, `convex/model/gradebook.ts`                                                                                                           |
| Cálculo del total          | `lib/gradebook.ts`, `lib/grading.ts`                                                                                                                               |
| Periodos y asociación      | `convex/model/academicPeriodGroups.ts`, `lib/academic-period-groups.ts`, `components/teaching/classes/course-task-period-group.tsx`                                |
| Configuración              | `convex/academicSettings.ts`, `components/settings/academic-settings.tsx`, `components/settings/grading-weights-fields.tsx`                                        |
| Pruebas específicas        | `convex/courseGradebook.test.ts`, `tests/course-gradebook.test.tsx`, `tests/gradebook-total.test.ts`, pruebas `academic-period-groups` y `table-column-visibility` |

## Cómo continuar y verlo

En un checkout nuevo, con las dependencias del proyecto disponibles:

```sh
git fetch origin
git switch --track origin/handoff/grading-notes
pnpm dev
```

Configurar las credenciales y el despliegue Convex de desarrollo por los canales
locales habituales; `.env.example` documenta las variables. No incluir secretos
en Git. Frontend y backend deben ejecutarse desde esta misma rama.

La interfaz aparece en la pestaña **Gradebook** de un curso para un profesor
asignado o un administrador autorizado. La vista del estudiante sigue siendo
solo una base visual, sin el reporte docente ni sus consultas.

Los datos del campus `gradebook-groups-demo` se crearon en un despliegue de
desarrollo; no viajan con la rama ni existen necesariamente en el despliegue
personal de otro desarrollador. No ejecutar un esquema antiguo contra esos
datos: `courseTasks.academicPeriodGroup` y los agrupadores del periodo forman
parte del esquema de esta rama. No borrar esos campos para eludir la validación.

## Validación

Repetida sobre la base `f634bdf` con Node 24.16.0:

- 280 pruebas unitarias, 1560 de componentes y 1021 de backend: correctas.
- ESLint de la aplicación y de todos los archivos TypeScript modificados:
  correcto, sin warnings.
- Build de producción de Next.js con Webpack, incluido TypeScript: correcto.
  Se usaron valores públicos de ejemplo y se deshabilitó la subida de sourcemaps.
  El sandbox impidió leer `.env.local`; no se validaron credenciales reales.
- `git diff --check`: correcto.

El lanzador de pnpm estaba bloqueado por los permisos de su almacén durante la
integración. Se ejecutaron directamente los CLI ya instalados que usan los
scripts del proyecto, sin instalar dependencias:

```sh
node node_modules/tsx/dist/cli.mjs --test tests/*.test.ts
node node_modules/vitest/vitest.mjs run --config vitest.components.config.mts
node node_modules/vitest/vitest.mjs run
node node_modules/eslint/bin/eslint.js app components lib --max-warnings 0
node node_modules/next/dist/bin/next build --webpack
```

Estos resultados no equivalen a una comprobación visual autenticada ni a un
despliegue de Convex o del frontend.

## Pendientes y límites conocidos

- Comprobación visual autenticada del Gradebook y del drawer con datos reales
  de desarrollo; no se certificó ese recorrido en navegador.
- Definir el comportamiento del botón `+`, que permanece deshabilitado.
- Total del periodo completo, reporte de notas para estudiantes y captura de
  notas de categorías propias: no implementados.
- Las ponderaciones heredadas son las actuales; no hay instantáneas para
  reconstruir resultados históricos.
- La matriz docente rechaza más de 100 actividades y acota cada respuesta a
  200 pares alumno/actividad. No devuelve totales de una matriz truncada.
- No reclasificar ni migrar actividades antiguas por sus fechas.

No se añadieron dependencias para este trabajo ni se desplegó producción durante
la preparación del traspaso.
