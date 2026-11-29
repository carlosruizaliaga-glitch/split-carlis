# Split Carlis 🐱🐈‍⬛

Gastos, menú semanal y lista de la compra de Carlos y Amparo (y de Monchi y Hierba). App web instalable (PWA).

## Módulos
- **Barra de abajo**: 🏠 Inicio · 💶 Dinero (Presupuesto · Común · Split · Personal) · 🍽️ Comida (Menú · Recetas · Compra) · 🧹 Tareas.
- **📊 Presupuesto** (mod-money.js): presupuesto mensual por categoría con lo gastado en Split y en la cuenta común, recibos aún por pasar (rayado) y lo que queda por día; propuesta con la media de 3 meses y los recibos; se pueden excluir grupos de Split (p. ej. Viajes). *Recibos*: fijos (se apuntan solos) o variables (piden el importe real), desde la cuenta común o pagados por una persona (gasto de Split); sustituyen a los «Gastos fijos». *Año*: gráfico por meses, en qué se va, fijo vs variable y exportar CSV.
- **🏦 Cuenta común**: saldo, previsto a fin de mes, aportación fija de cada uno (se apunta sola) y aportaciones sueltas; los gastos desde la común no cambian el saldo de Split. Se puede pagar desde la común en el formulario de gasto y al «Terminar compra».
- **⬆️ Importar / ⬇️ exportar CSV del banco** (Común y Personal): lee el CSV de movimientos de ING (o parecido), no repite lo ya importado, propone categoría (reglas aprendidas al corregir → comercios conocidos → categoría de ING), las transferencias de cada uno en la común son su aportación (sustituye a la fija de ese mes), avisa de posibles duplicados con Split (mover a la común, dejar los dos o saltar) y puede tomar el saldo del extracto. Los extractos se guardan en `import/`, que no se sube a Git.
- **🔒 Personal**: ingresos, gastos y presupuesto de cada persona, cifrados en el móvil con un PIN (PBKDF2 + AES-GCM) antes de sincronizar; la otra persona y el servidor no pueden leerlos. Se bloquea a los 3 minutos en segundo plano. Sin el PIN no se recupera.
- **🏠 Inicio** (pantalla de entrada): comidas de hoy y mañana, lo que queda de semana por planificar, lo que falta comprar para el menú de los próximos 7 días, esenciales por reponer y el saldo de gastos.
- **💶 Gastos**: saldo entre los dos, movimientos, resumen. Grupos (Casa, Ocio, Viajes…), categorías, varias monedas, reparto a medias / % / importes.
- **🍽️ Menú**: semana con desayuno, comida, cena y tupper. Plantillas de semana, "sugerir huecos", copiar semana anterior.
- **🍳 Recetas** (pestaña propia, conectada con Menú y Compra): cada receta con sus ingredientes y cantidades para 1 persona. Su ficha muestra los ingredientes para N personas y el coste, con «📅 Al menú» y «🛒 A la lista». También se pueden elegir varias a la vez (desde Recetas, desde «Planificar eligiendo recetas» en Menú o desde «🍳 Desde recetas» en Compra).
- **🛒 Compra**:
  - *Lista*: estilo maleta de Wanderfin (plantillas, sin duplicados, secciones del súper, cantidades −/+), creada a mano o desde el menú con cantidades y precios.
  - *Esenciales*: lo que se compra aunque no esté en el menú (leche, café, sal, especias, limpieza, higiene, Monchi y Hierba…). Cada uno con su frecuencia; avisa de lo que toca reponer según la última compra.
  - *Terminar compra*: guarda la compra y crea el gasto en Split (Casa · Supermercado · a medias).
  - *Comparar*: total en cada súper, si compensa ir a dos y alternativas más baratas.
  - *Precios*: precio por súper editable con historial. Los "est." son orientativos hasta que se apunte el real.
  - *Ahorro*: acumulado y por mes frente a la media de los súpers.

## Datos
Supabase (proyecto "Split Carlis"): tabla `sc_items`, un registro por dato (gasto, receta, hueco del menú, producto…), con "gana el último cambio". Copia en cada móvil: funciona sin conexión y sincroniza al volver la red. Acceso con el código de casa.

## Archivos
`core.js` (común y navegación) · `mod-split.js` · `mod-menu.js` · `mod-shop.js` · `mod-settings.js` · `logic.js` (cálculo de deudas) · `shoplogic.js` (precios y comparador) · `catalog.js` (súpers, productos, recetas y plantillas iniciales) · `store.js` (almacén y sincronización).

## Probar en local
`python -m http.server 8766` y abrir `test.html` (nube simulada, no toca los datos reales; no se sube a git).

## Nota
El plan gratuito de Supabase pausa el proyecto si pasa 1 semana sin ningún uso. Si ocurre: supabase.com → proyecto Split Carlis → "Restore".

## Navegación y apariencia
- **Atrás** (gesto o botón del móvil): cada pantalla, pestaña, hoja y diálogo es una entrada del historial; atrás cierra lo abierto o vuelve a la pantalla anterior hasta Inicio, y desde Inicio sale de la app.
- **Ajustes** en apartados con subpágina. *Apariencia* (en cada móvil, archivo look.js): tema automático/claro/oscuro, color principal, fondo y tamaño de letra.

## Nutrición
- Cada alimento del catálogo trae kcal, proteínas, hidratos, grasas, fibra y sal (por 100 g/ml, o por unidad si se cuenta en unidades), editables en el producto.
- Recetas: nutrición por persona con % de la ingesta de referencia (IR) y reparto de calorías. Menú e Inicio: kcal por persona de cada día. Lista: nutrición de cada línea y resumen por persona.

## Despensa, productos y editores
- **Despensa** (Compra → Despensa): lo que hay en casa. Al terminar una compra entra lo comprado; las comidas del menú se descuentan al acabar su día (o antes con «Ya la hicimos»; «No la hicimos» no descuenta); los esenciales bajan solos según su frecuencia. Ajustable a mano (−/+, cantidad exacta, «Se ha acabado», quitar). Lo que queda se calcula (ajuste a mano + compras − menú − uso diario), así los dos móviles coinciden. La lista desde el menú y el aviso de Inicio solo piden lo que falta.
- **Productos** (Compra → Productos): catálogo completo con buscador, 🛒 para añadir a la lista, elegir varios (mover de sección, esenciales, borrar), duplicar, recetas que lo usan y lo que hay en casa.
- **Ajustes**: esenciales, secciones del súper (orden de la lista), plantillas de la lista y del menú (también «Guardar como plantilla» desde la lista y la semana).
- Datos nuevos en `sc_items`: `stock`, `section`, `shoptpl`, `menutpl`.

## Tareas del hogar (mod-chores.js)
- **Tareas** con emoji, puntos de esfuerzo (1-10), frecuencia (diaria, días concretos, semanal, cada N semanas, mensual), quién puede hacerlas y pausa.
- **Sin planificación**: con «▶️ Empezar tareas» se eligen las de ese momento (la frecuencia de cada tarea sugiere las que «tocan»), quién las hace (las dos personas o una) y la app las reparte según los puntos de los últimos 14 días y quién hizo cada una la última vez (retocable antes de empezar). Lo que no se termina no se arrastra ni penaliza. El calendario muestra lo hecho.
- **Compra y cocina a mano**: en «Empezar tareas» también se pueden añadir «Hacer la compra» y «Cocinar» aunque sigan siendo automáticas (la compra se marca sola al «Terminar compra»; las comidas del menú siguen creando su tarea).
- **Tareas a dos**: una tarea puede tocar a los dos (👥 en el reparto o en «Le toca a») o marcarse «La hicimos juntos»; los puntos se reparten a medias y cuenta como hecha para ambos.
- **Conexión**: «Cocinar» = cada comida del menú (comida y cena por defecto); se marca con «Ya la hicimos» y se ve quién cocina en el menú e Inicio. «Hacer la compra» se marca sola al terminar la compra (la hace quien paga).
- **Ranking** (semana, mes, siempre), 20 logros con progreso, premios editables (ganar la semana, ganar el mes o cada X puntos) con «Disfrutado».
- Ajustes se abre con el ⚙️ de la cabecera. Datos nuevos en `sc_items`: `chore`, `chorewk`, `reward`.

## Automatismos y atajos (mod-auto.js y mejoras)
- **Gasto del súper apuntado a mano** → pregunta «¿Era la compra de la lista?»: lo marcado entra en la despensa, sale de la lista, la compra queda ligada al gasto y cuenta como la tarea «Hacer la compra». En la lista: «He hecho la compra (toda la lista)» y aviso de productos con más de 2 semanas.
- **Gastos rápidos** (Inicio y Saldo) con lo que más repetís; **gastos fijos** mensuales (Ajustes o «Repetir cada mes» al crear un gasto; id `rec-<id>-<mes>` para no duplicar); **Resumen** compara con el mes anterior.
- **Menú**: «✨ Sugerir la semana» con vista previa (favoritas ⭐ y lo que hay en la despensa salen más); Inicio propone planificar si no hay menú.
- **Tareas**: deslizar para marcar, «Hechas todas las mías de hoy», resumen de la semana pasada (lunes a miércoles) y cálculos del ranking en memoria.
- **Recordatorios** (Ajustes): avisos de tareas pendientes desde la hora elegida y resumen del lunes, vía sincronización periódica del service worker (hora aproximada; sin servidor de avisos).
- **Copias automáticas** semanales en el móvil (Cache Storage, 6 últimas) con descargar/restaurar.
- Compra → **Análisis** reúne Comparar y Ahorro.

## Servicios externos (mod-extras.js) y avisos (Supabase)
- ⚡ Precio de la luz PVPC por horas (REE apidatos): en Inicio y en las tareas con electrodoméstico.
- 🌦️ Tiempo y ciudades (Open-Meteo): Inicio, menú (emoji por día), tareas que dependen del tiempo y «Sugerir la semana» (cuchara si hace frío, fresco si hace calor).
- 🎉 Festivos nacionales y de la comunidad (Nager.Date): menú, Inicio («mañana es festivo: haced la compra»).
- 💱 Tipos de cambio del BCE (Frankfurter): se actualizan solos y el gasto en otra moneda usa el cambio de su fecha.
- ⛽ Gasolineras más baratas cerca (Ministerio): desde «Gasto rápido».
- 📷 Código de barras (cámara con BarcodeDetector) → Open Food Facts (nombre, envase, nutrición, Nutri-Score) y precios de la comunidad (Open Prices).
- 🌍 Descubrir recetas (TheMealDB) e importarlas enlazando ingredientes con el catálogo.
- 🧾 Leer tickets (OCR.space): total, fecha y súper; marca en la lista lo que aparece en el ticket.
- 🔔 Avisos push a la hora exacta: tablas `sc_push_config` / `sc_push_subs`, funciones `sc_push_public|register|unregister`, Edge Function `sc-push` y pg_cron `sc-push` cada hora.
- Ciudad y comunidad en Ajustes → Servicios y ubicación (compartido); clave de OCR.space por móvil.
