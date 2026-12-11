# Ponderación institucional y por curso

La ponderación configura la contribución de las categorías al total docente de
cada agrupador académico. No calcula el total del periodo completo ni cambia las
notas, escalas, umbrales, borradores o publicaciones existentes.

## Herencia

- `schools.gradingWeights` define los porcentajes institucionales.
- Un curso sin `classes.gradingWeights` hereda los valores institucionales
  **vigentes**, aunque se haya creado antes de configurar esos valores.
- Un curso con `gradingWeights` conserva un reparto propio completo. Cambiar la
  institución no modifica ese reparto.
- Desactivar «Personalizar ponderación de este curso» elimina únicamente la
  personalización y vuelve a los valores institucionales actuales.
- Si no existe ninguna configuración, la consulta devuelve `weights: null`.
  No se supone un reparto 50/50 ni se transforma la ausencia en cero.

Los cambios institucionales afectan al reparto efectivo de los cursos que heredan.
Por eso estos datos representan la configuración actual, no un historial de
ponderaciones para reconstruir reportes de fechas anteriores.

## Categorías y validación

`lib/grading-weights.ts` conserva `assignment` y `quiz` como identidades de
plataforma, separadas de los formatos `files` y `quiz`. Las categorías propias
usan un identificador estable `custom:<id>`, creado una sola vez al añadir la
fila; cambiar su nombre no cambia su identidad. No se añade otra tabla ni otro
motor de calificación.

Cada entrada contiene `category`, `weightBps` y un `name` opcional. Las categorías
propias requieren nombre; las de plataforma tienen nombres fijos traducidos en
`messages/` y el servidor rechaza asignarles un nombre propio. Los registros
anteriores siguen siendo legibles, sin migración; si contienen un alias de
plataforma, el editor lo ignora y muestra siempre el nombre canónico.

20% se guarda como 2000 y 100% como 10000. Se admiten dos decimales porcentuales
y 0% para una categoría que no contribuya. El servidor valida identificadores
únicos, nombres no vacíos de hasta 80 caracteres, hasta 50 categorías, porcentajes
enteros en centésimas y una suma exacta de 10000. Una categoría de plataforma
omitida en registros anteriores sigue significando 0%; el editor siempre muestra
ambas, sin permitir eliminarlas. Una categoría propia con 0% conserva su identidad
y no equivale a eliminarla.

La misma tabla de `GradingWeightsFields` permite editar los nombres de las filas
propias y todos los porcentajes, añadir filas desde el botón circular del total
y quitar solo las filas propias.
Las filas de plataforma llevan el sello de FlexiDual y una explicación accesible.
Al personalizar un curso se copian los identificadores, nombres y porcentajes de
la plantilla vigente; se pueden quitar las filas propias heredadas y añadir otras
sin modificar la institución. Desactivar la personalización vuelve a heredar.

`courseTasks.gradingCategory` identifica la categoría de una actividad calificable.
Las actividades nuevas reciben en el servidor su categoría habitual cuando no se
especifica otra: `quiz` para quices y `assignment` para entregas calificables.
Los formularios de creación y edición no muestran un selector de categoría.
Activar la calificación de una actividad antes no calificable también
asigna `assignment`. Editar una actividad ya calificable conserva su categoría
guardada, incluida su ausencia en registros antiguos; no se reclasifica el
historial ni se muestra la categoría en el resumen de la actividad. Una
categoría asignada no se puede cambiar una vez creada una evaluación.
La escala y `expectedGrading` no incluyen porcentajes ni categorías.
Las categorías propias no amplían el validador de `courseTasks.gradingCategory`:
los assignments y quizzes siguen usando sus categorías de plataforma. Las columnas manuales del Gradebook permiten registrar notas en estas categorías;
no crean entregas ni preguntas de quiz.

## Gradebook docente por agrupador

La tabla muestra el alumnado actual, el total del agrupador seleccionado y una
columna agrupada por actividad, subdividida en puntaje y comentario. La cabecera
muestra el título, la fecha de entrega sin hora en la zona del curso y el badge de
categoría. El selector inicia en el agrupador de la fecha local al abrir la vista;
las actividades antiguas sin asociación se consultan por separado. Sin agrupadores,
se muestra el periodo completo. No se reclasifican actividades por sus fechas.

`lib/gradebook.ts` aplica esta regla:

1. Usa las notas publicadas de actividades asignadas al alumno y las notas
   manuales privadas de su curso. Normaliza cada puntaje por el máximo guardado
   con esa evaluación.
2. Promedia los porcentajes con igual peso por actividad dentro de cada categoría.
3. Aplica las ponderaciones actuales del curso o las institucionales heredadas.
4. Excluye los borradores de actividades y las notas pendientes, sin convertirlas
   en cero. Un cero publicado o registrado en una columna manual sí contribuye.
5. Si una categoría no tiene notas computables, redistribuye proporcionalmente los
   pesos disponibles. El resultado se conserva como provisional en los datos y
   se explica en la ayuda del total, sin badge en la celda.

La aritmética conserva las proporciones exactas y solo redondea el porcentaje y
la nota finales, reutilizando las conversiones de `lib/grading.ts`. La nota usa la
política institucional actual para el reporte; cada actividad conserva su escala
histórica. El porcentaje del propio agrupador no se aplica a su total: corresponde
al futuro total del periodo académico.

Sin ponderaciones, o ante una nota publicada sin categoría configurada o con datos
inválidos, el total muestra `—` con una explicación. Nunca se muestra un resultado
aparentemente completo a partir de una matriz truncada.

`courseGradebook.get` exige los permisos de gestión de actividades existentes.
Comprueba la matrícula de los alumnos solicitados y limita la matriz a un máximo
de 100 actividades y 200 pares alumno/actividad por respuesta. Pagina hasta 25
alumnos, reduciendo el tamaño de página cuando aumenta el número de actividades.
El alumnado se ordena con el componente compartido de tabla y solo se consultan
las celdas de la página; no hay suscripciones independientes por celda.

Esta lectura es **exclusivamente docente**. Puede incluir una nota de quiz ya
publicada por el profesor cuya visibilidad al estudiante esté programada para el
cierre. No debe usarse para la vista del alumno: su acceso sigue sujeto a las
reglas de publicación y visibilidad existentes.

Pulsar el puntaje de una actividad, incluido un assignment pendiente asignado al alumno, abre el
mismo `CourseTaskTeacherReview` que usa el botón `Review` de la actividad. No hay
un segundo editor ni otro mecanismo de guardado. Los quizzes conservan su revisión
por preguntas y sus restricciones de entrega. Las actualizaciones de notas
refrescan la matriz mediante la consulta reactiva existente.

## Columnas manuales

El botón `+` crea una columna con nombre, agrupador, categoría efectiva del curso
(incluidas las propias) y puntos máximos. El agrupador seleccionado se preselecciona;
la vista de actividades antiguas sin agrupador exige elegir un corte si los hay.
Sin agrupadores se usa el periodo completo. Los máximos y decimales se validan
con la política institucional y se conserva la escala de la columna.

`courseGradebookColumns` guarda la definición; `courseGradebookGrades` guarda
una celda por columna y estudiante, con versión, autor y fecha. No se crean tareas,
entregas, intentos, mensajes ni notificaciones. Las celdas se editan desde la tabla;
cero es una nota real y vacío es pendiente. Los comentarios son opcionales.
Los registros borrados a blanco conservan su versión para impedir que una
petición antigua vuelva a escribir sobre ellos.

Estas notas se guardan privadas y solo alimentan la vista previa docente. Guardar
no publica al estudiante ni implementa el cierre de cortes. No se utilizan las
rutas públicas de consulta de notas de actividades para devolverlas.

El nombre se puede cambiar; corte, categoría y escala se bloquean tras el primer
registro de calificación. Solo se eliminan columnas sin registros. Se protegen
cursos, cortes y categorías referenciados; cambiar la herencia del curso tampoco
puede dejar sus columnas sin categoría. Los cambios institucionales respetan las
personalizaciones de los cursos.

La creación es idempotente y los guardados comprueban versiones de la columna y
de la celda. Los formularios conservan lo escrito ante errores; cargar una versión
concurrente requiere una acción explícita. Hay una consulta adicional únicamente
para la celda abierta, que sigue actualizada aunque cambie la página de la tabla.
El límite de 100 columnas y 200 pares alumno/evaluación incluye ambas fuentes.

## Responsabilidades y seguridad

- `lib/grading-weights.ts`: reglas puras y conversión de porcentajes del formulario.
- `convex/model/gradingWeights.ts`: validadores, resolución de herencia y
  comprobaciones de versiones/categoría.
- `academicSettings`: consultas y escritura institucional autorizadas.
- `classes.createWithSchedule` / `classes.update`: configuración propia del curso,
  con los permisos administrativos existentes.
- `GradingWeightsFields`: los mismos controles para institución y curso.
- `lib/gradebook.ts`: agregado puro por categorías, sin acceso a datos.
- `courseGradebook`: lectura docente autorizada y acotada por agrupador/página.
- `CourseGradebook`: presentación con `DataTable` y el drawer compartido de revisión.

Los profesores que pueden calificar no reciben por ello permiso para editar el
reparto del curso. Las escrituras comprueban `expectedVersion` institucional o
`expectedGradingWeightsVersion` del curso. Un formulario antiguo que omita estos
campos conserva la configuración. Las lecturas de configuración solo resuelven
curso/institución; la lectura docente del gradebook consulta la matriz acotada
descrita arriba. Ninguna de estas consultas escribe datos.

Los editores actuales envían `replaceCategories: true` al reemplazar la lista
completa. Sin esa intención explícita, el guardado compartido rechaza perder
categorías propias: una pestaña antigua que solo serializa
los dos porcentajes no puede borrarlos silenciosamente. La comprobación no
concede permisos ni sustituye la versión esperada. Volver a heredar con `null`
sigue siendo una operación explícita.

## Límites

- No se implementa el total del periodo completo, un reporte de totales para
  estudiantes ni la publicación de las notas manuales.
- La herencia es explícita y vigente; los reportes históricos necesitarán su propio
  contrato temporal. El total actual no reconstruye ponderaciones anteriores.
- No hay clasificación ni migración automática de actividades antiguas.
- La configuración y la lectura no añaden contadores, trabajos de resumen ni
  escrituras para recalcular notas.
