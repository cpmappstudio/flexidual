# Agrupadores del periodo académico

Se configuran al crear o editar un periodo en `settings/academic`. Sin
`academicPeriods.groups`, el periodo completo sigue siendo el único agrupador
implícito, con un peso del 100%. No se crean registros duplicados ni se migran
periodos existentes.

## Fechas y porcentajes

Al habilitar agrupadores se crean dos; la cantidad puede cambiar hasta el número
de días del periodo. Cada agrupador ocupa al menos un día natural. El reparto
inicial incluye ambos extremos y produce duraciones que difieren como máximo en
un día. Se conserva el límite existente del periodo de 400 días de diferencia
entre sus fechas.

Cada entrada guarda `id`, `name`, `endDate` y `weightBps`. El primer inicio es el
inicio del periodo; los siguientes son el día posterior al fin anterior. El
último fin debe coincidir con el del periodo. No se almacenan inicios redundantes
ni otro conjunto de valores para el slider.

Para N agrupadores hay N − 1 límites móviles. El slider y los campos de fecha
editan esos mismos límites en pasos de un día, sin cruzarlos. Los extremos del
periodo permanecen fijos. Las fechas civiles `YYYY-MM-DD` se calculan con los
helpers existentes de `lib/time-zone.ts`, sin sumar duraciones de horas locales.

Los porcentajes usan la misma conversión a centésimas que las categorías:
100% = 10000. Se permiten dos decimales y 0%, con una suma exacta de 100%. El
redondeo del reparto inicial se distribuye para no generar totales de 99,99%.

Cambiar la cantidad redistribuye fechas y pesos, conserva los identificadores y
nombres de las primeras filas y quita las últimas si se reduce. Cambiar el rango
general redistribuye fechas y conserva nombres, identificadores y porcentajes
si la cantidad no cambia. Si el nuevo rango tiene menos días que agrupadores,
la cantidad se reduce al número de días.

## Guardado y compatibilidad

Solo los administradores institucionales pueden escribir. Se mantienen los
permisos de lectura y las restricciones existentes para modificar o eliminar
periodos usados por cursos. Configurar agrupadores no cambia las fechas de los
cursos, sesiones, sincronización de Abeka ni resúmenes semanales.

`updatePeriod` distingue entre omitir `groups` (conservar), enviar `null`
(deshabilitar) y enviar la lista completa (reemplazar). La escritura explícita
comprueba `expectedGroupsVersion`; los cambios incrementan `groupsVersion`.
Esto incluye cambiar el inicio del periodo, del que depende el primer agrupador.
Un guardado sin cambios no incrementa esa versión. Un editor antiguo tampoco
puede cambiar las fechas de un periodo agrupado sin conocer esa versión.

Las reglas de fechas, nombres, identificadores y porcentajes se comparten entre
cliente y servidor en `lib/academic-period-groups.ts`. El validador estructural de
Convex se comparte con el esquema. El formulario recibe el tipo de la consulta,
sin mantener otra definición manual del periodo.

## Asociación de actividades

Los assignments calificables y quizzes nuevos preguntan por el agrupador cuando
el periodo del curso los tiene habilitados. También se pregunta al habilitar la
calificación de una actividad antes no calificable. El control y la preselección
se comparten entre ambos editores.

La sugerencia usa la fecha de entrega/cierre; si no existe, la disponibilidad
programada; sin ninguna de ellas, la fecha actual. Se resuelve el día en la zona
horaria del curso. Una fecha fuera del periodo deja la selección vacía: el
profesor debe elegir, sin asignar arbitrariamente el primer o último agrupador.
Una elección manual prevalece aunque después se cambien las fechas.

Se reutiliza `academicSettings.getGradingForCourse`, autorizado con
`requireTaskManager`, para obtener la configuración sin otra consulta del editor.
La creación comprueba en el servidor el periodo, el identificador y la versión
del agrupador. Sin agrupadores no aparece el control y el periodo sigue siendo el
único agrupador implícito.

`courseTasks.academicPeriodGroup` guarda únicamente `{ periodId, groupId }`.
No copia nombres, fechas ni porcentajes, y no sustituye `gradingCategory`
(`assignment`/`quiz`). Las ediciones ordinarias conservan esa asociación; no se
reclasifican actividades anteriores ni se infiere otra asociación al modificar
sus fechas. La publicación también valida los intentos temporales creados antes
de habilitar agrupadores.

El índice `by_academic_period_group` permite comprobar referencias por periodo y
agrupador sin recorrer cursos o entregas. No se pueden eliminar ni deshabilitar
agrupadores referenciados, incluidos los intentos temporales hasta su limpieza
y las columnas manuales del Gradebook. Las publicaciones oficiales también
protegen sus referencias aunque se eliminen las actividades de origen.
Los identificadores iguales de instituciones o periodos diferentes no se
confunden. Cambiar nombres, fechas o porcentajes no mueve actividades guardadas.

Configurar agrupadores no recalcula notas. El Gradebook calcula el total docente del agrupador al consultar
sus notas, según las [reglas de ponderación](grading-weights.md#gradebook-docente-por-agrupador).
La publicación oficial del corte conserva los resultados y la configuración
usada en ese momento; modificar porcentajes no reescribe ese historial.

El slider local adapta el [componente oficial de shadcn](https://ui.shadcn.com/docs/components/base/slider)
a la [API instalada de Base UI](https://base-ui.com/react/components/slider).
No requiere nuevas dependencias.
