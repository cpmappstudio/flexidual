# Ponderación institucional y por curso

La ponderación configura la contribución de las categorías al total docente de
cada agrupador académico. La publicación oficial conserva una copia de las notas
y de la configuración usada, sin modificar las publicaciones de cada actividad.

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
Estos datos representan la configuración actual. Cada publicación oficial
conserva su propia configuración para consultar el resultado histórico.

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
guardada, incluida su ausencia en registros antiguos. Si ya hay evaluaciones,
el editor de Actividades bloquea los cambios de una categoría asignada.

En un curso abierto, el docente o administrador autorizado puede corregir la
categoría desde la cabecera de la actividad en el Gradebook, incluso con notas.
Un examen entregado en PDF puede contar como `quiz` y conservar su formato de
entrega, los archivos y las evaluaciones. El cambio invalida la revisión en
curso. El estudiante conserva la nota oficial anterior hasta la nueva publicación.

Para cursos abiertos sin cortes, `migration.backfillGradebookCategories` con
solo `classId` devuelve una vista previa de las actividades calificables ya
disponibles y sin categoría. Excluye los cursos con una revisión activa o una
publicación oficial. La propuesta usa el formato de la actividad, nunca el título.
Revisar primero las filas con `hasGrades: false` y después las que tienen notas.
Para aplicar un lote, enviar en `approved` las filas revisadas de ese curso.
Se omiten las actividades ya clasificadas. Si cambió la versión, la propuesta
o la presencia de evaluaciones, se cancela el lote y se debe repetir la consulta.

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

1. Usa la última calificación válida de las actividades asignadas al alumno y las notas
   manuales privadas de su curso. Normaliza cada puntaje por el máximo guardado
   con esa evaluación.
2. Promedia los porcentajes con igual peso por actividad dentro de cada categoría.
3. Aplica las ponderaciones actuales del curso o las institucionales heredadas.
4. Excluye las actividades sin publicar y las notas pendientes. La vista docente
   incluye los borradores de calificaciones y los ceros registrados explícitamente.
5. Si una categoría tiene actividades disponibles en el curso pero ninguna
   asignada al estudiante, redistribuye su peso entre las demás categorías
   con nota. La vista del estudiante muestra los porcentajes que se aplicaron
   a su nota, calculados con las categorías de la publicación.
   Si la categoría tiene peso y aún no hay actividades disponibles,
   el total sigue siendo provisional. Sin notas con peso no hay definitiva.

La aritmética conserva las proporciones exactas y solo redondea el porcentaje y
la nota finales, reutilizando las conversiones de `lib/grading.ts`. La nota usa la
política institucional actual para el reporte; cada actividad conserva su escala
histórica. El porcentaje del propio agrupador no se aplica a su total: corresponde
al total del periodo académico.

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
por preguntas y sus restricciones de entrega. Cuando vence el plazo general y
el individual, si lo hay, un docente puede registrar un cero por ausencia de
intento incluso después del cierre del curso. Conceder un nuevo plazo requiere
que el curso siga abierto. El cero se guarda como borrador con origen `no_attempt`, sin crear respuestas
ni entregas, y sigue la misma publicación que las demás notas. Guardar el cero
impide conceder acceso individual, incluso si la nota sigue en borrador.
Las actualizaciones de notas refrescan la matriz mediante la consulta reactiva existente.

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

Estas notas se guardan privadas y alimentan la vista previa docente. Guardar no
publica al estudiante: se incorporan al resultado oficial cuando el profesor
publica el corte. No se utilizan las rutas de consulta de notas de actividades
para devolverlas.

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

## Base de cálculo para la publicación (fase 1)

`getGradebookPublicationReadiness` reutiliza el total existente por estudiante y
devuelve los índices de las notas pendientes o inválidas. Para publicar exige un
total válido y no provisional. Una actividad asignada sin nota bloquea incluso
si su categoría pesa 0%; una actividad no asignada no bloquea. La vista previa
conserva sus reglas de exclusión y redistribución actuales.

`calculatePeriodGradebookTotal` recibe los porcentajes de los cortes configurados
y sus notas oficiales publicadas. Normaliza cada nota por la escala guardada con
su publicación, aplica el porcentaje de ese corte y redondea al terminar la suma.
No calcula la definitiva desde porcentajes de presentación ya redondeados ni
redistribuye pesos de cortes faltantes. Exige todos los cortes, incluidos los de
0%, y una suma de porcentajes de 100%. Sin cortes configurados, el periodo completo
es el único corte implícito de 100%.

El cálculo no depende de que haya terminado el periodo. El servidor de la
definitiva automática reutiliza esta función con los resultados oficiales.

## Publicación oficial del corte: servidor (fase 2)

`courseGradebookPublications.prepare` captura las actividades del corte y la
configuración efectiva: categorías propias o heredadas, política de calificación
y porcentajes reales de los cortes. Prepara las notas de todo el alumnado en
lotes reanudables, con límites de celdas y lectura; nunca limita la publicación
a la página visible del Gradebook. La preparación es privada e idempotente.

Las actividades usan su última revisión válida, incluido un borrador docente,
sin publicar ni reemplazar la nota individual de la actividad. La tabla y el
editor comparan la evaluación con la última publicación del corte o, si aún no
existe, con la publicación individual. Restaurar la nota y el comentario de la
misma entrega elimina el borrador. Una nueva entrega conserva su borrador aunque
reciba la misma nota. En los quizzes importan también los puntos por pregunta y
el origen de la nota. Las columnas manuales comparan la nota y el comentario.
Los quizzes deben
estar completos y cumplir sus reglas existentes de disponibilidad. Las columnas
manuales conservan puntajes, comentarios y escala. Una nota pendiente o inválida
bloquea todo el corte; cero es una nota válida y una actividad no asignada no
bloquea. Los resultados paginados permiten identificar el alumno y la evaluación
pendientes.

La preparación pasa a `ready` únicamente al completar todo el alumnado sin
bloqueos. `publish` comprueba otra vez permisos y configuración y cambia el
estado a `published` en una sola transacción: no hay publicación parcial.
Los cambios relevantes de notas, actividades o matrícula invalidan la
preparación; los cambios institucionales se comprueban durante los lotes y al
publicar. Una nueva preparación exige revisar y confirmar sus resultados.

Cada publicación conserva resultados y configuración, incluso tras una corrección
posterior. Solo se limpian intentos privados fallidos o bloqueados al reemplazarlos;
el historial publicado se conserva y protege sus referencias al curso y al corte.
La publicación individual de actividades mantiene sus reglas existentes y no
depende de la publicación oficial del corte.

## Publicación docente y consulta estudiantil

«Ponderación» muestra los porcentajes del curso. Quienes pueden editar el curso
pueden ajustarlos mientras esté abierto. Las actividades se clasifican desde
su encabezado. «Añadir nota» crea una columna manual.

La tabla muestra el promedio actual en la escala institucional y distingue
«Pendiente», el cero y las actividades no asignadas (—). Un lápiz marca cada
borrador, incluso si solo se editó el comentario o si toda la columna está en
borrador. Actividades y Calificaciones usan la misma revisión del quiz y el
plazo de cada estudiante. Una nota programada se identifica en el detalle de
la celda. Publicar el periodo hace visibles la nota y el comentario, pero las
respuestas correctas siguen bloqueadas hasta el cierre correspondiente. Si el
promedio difiere de la nota publicada, la tabla muestra ambos valores.

Al completar las notas, «Publicar corte» o «Publicar definitiva» prepara la
revisión. Si ya existe una publicación, «Revisar borradores» permite comparar
las versiones. Solo la confirmación explícita publica. El estudiante conserva
la versión anterior hasta ese momento. Una revisión abierta en otro corte
permite continuarla o sustituirla explícitamente. Las actividades sin corte
no se publican como un corte adicional cuando el periodo tiene agrupadores.

`courseGradebookCutStates` guarda solo metadatos de revisión y la referencia a
la última publicación de cada corte. La fila con `groupId: null` también registra
los cambios de matrícula comunes al curso. Estas marcas no se añaden al documento
público del curso. Las mutaciones de origen actualizan las marcas en la misma
transacción; guardar el mismo valor con otra versión invalida una revisión abierta
sin inventar cambios de contenido. Cada nota que difiere del corte publicado
cuenta una sola vez. Restaurarla descuenta únicamente esa diferencia.
La configuración institucional se vuelve a
comparar al consultar el estado y al publicar.

Para publicaciones previas, `courseGradebookPublications.backfillCutStates`
reconstruye ese índice en lotes sin recalcular ni reescribir notas oficiales. Es
idempotente y debe ejecutarse antes de habilitar la nueva vista en un despliegue
con publicaciones existentes. Al eliminar un curso se limpia su índice por lotes.

El estudiante consulta únicamente su resultado de la última publicación oficial
del corte, con sus actividades asignadas y comentarios. La consulta deriva la
identidad autenticada y comprueba la matrícula actual; no admite un identificador
de otro estudiante. No devuelve preparaciones, borradores ni resultados de otros
alumnos. Cambiar una nota de origen no altera lo que ya se publicó.

La campana recibe un aviso por estudiante y publicación, incluido un aviso de
definitiva. Se reutiliza el sistema de notificaciones existente con entrega por
lotes y claves de deduplicación. Los enlaces abren Gradebook en el curso y corte;
perder la matrícula oculta el aviso y revoca la consulta de notas.

## Definitiva automática

Cada publicación de un corte inicia una consolidación privada del periodo.
Exige todos los cortes configurados, incluso los de 0%, y una nota oficial por
estudiante en cada corte. Usa los porcentajes reales de los cortes vigentes al
publicar y las escalas históricas de sus notas oficiales. Las ponderaciones de
categorías ya están aplicadas en cada nota oficial del corte. No exige que haya
terminado el periodo.

Los lotes pueden reanudar una fila a mitad de estudiante y conservan el resultado
anterior hasta completar el curso. La definitiva se hace visible mediante un
único cambio de estado, con sus fuentes, porcentajes y política guardados.
La consulta docente «Definitiva del periodo» permite revisar todo el alumnado
mediante paginación; el estudiante solo recibe su propia nota.

Una corrección de corte con definitiva publicada muestra su impacto en el panel
y exige la acción explícita «Actualizar corte y definitiva», asociada a la versión
revisada. Si esa versión cambia, hay que revisar el impacto actualizado antes de
confirmar; el servidor también rechaza una confirmación retrasada. La corrección vuelve a consolidar
automáticamente y conserva las publicaciones anteriores. Cambiar la configuración
o las notas sin volver a publicar un corte no modifica las definitivas oficiales.

Una falla transitoria permite reintentar solo el cálculo, sin volver a publicar
cortes ni repetir sus avisos. Los bloqueos por falta de historial identifican el
corte y estudiante afectados; los cambios de configuración exigen revisar el
corte en lugar de reintentar a ciegas.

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
- `courseGradebookPublications`: preparación y confirmación docente del corte.
- `convex/model/gradebookPublication*`: contexto, celdas, validadores e invalidación
  transaccional de preparaciones cuando cambian sus datos de origen.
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

- La preparación admite hasta 100 evaluaciones por corte, igual que el Gradebook;
  supera la página visible de estudiantes mediante lotes en el servidor.
- La definitiva exige que la matrícula actual tenga resultado en todos los cortes.
  Una incorporación tardía sin historial requiere resolver esos cortes antes de
  consolidar; no se inventan notas ni se distribuyen sus porcentajes.
- La vista previa usa la herencia vigente; el resultado oficial conserva su
  configuración histórica. No se reconstruyen publicaciones anteriores a esta función.
- No hay clasificación ni migración automática de actividades antiguas.
- Configurar o consultar ponderaciones no recalcula publicaciones oficiales.
  La preparación explícita del corte sí guarda resultados mediante trabajos por lotes.

## Corrección de las unidades de calificación

Assignments y quizzes se introducen y muestran sobre `grading.maxPoints`.
La escala institucional se usa para promedios y definitivas. El servidor rechaza
nuevas escrituras con `institutionalPoints` para que los clientes anteriores
no vuelvan a introducir notas con otra unidad. La lectura de resultados
institucionales históricos sigue funcionando. Una edición que cambia solo
el comentario conserva el valor institucional exacto, incluida su precisión.

`migration.repairAssignmentScales` aplica únicamente registros aprobados,
en una transacción por curso, comprobando versiones y configuración. Retira
`institutionalScale` sin modificar puntos, comentarios ni autores. Incrementa
la versión, conserva el historial anterior y añade una entrada para cada
publicación corregida. No publica borradores ni envía notificaciones.
Rechaza quizzes, cursos cerrados, revisiones activas, definitivas publicadas
y valores que excedan el máximo. Repetir un lote ya corregido no escribe.

El lote CPCA del 16 de diciembre de 2026 se guarda localmente en
`scripts/data/assignment-scale-repair/before.json`, excluido de Git. Contiene
el estado original y las versiones, que deben conservarse para revisar o
revertir cada registro sin sobrescribir cambios posteriores.
El operador `scripts/repair-assignment-scales.mjs` comprueba los 297 registros
aprobados y las 10 excepciones. Sus modos son `plan`, `check`, `pilot`, `rest` y `verify`;
el segundo argumento es el archivo de estado original. `pilot` corrige los
43 borradores de Pre-Algebra. `rest` exige un piloto verificado y aplica los
demás cursos. Los reportes locales verifican puntajes, comentarios, autores,
versiones y conservación del historial. Si cambia la selección, se detiene
para revisarla de nuevo. Las diez excepciones requieren revisión del docente.
