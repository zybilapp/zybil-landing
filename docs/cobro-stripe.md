# Zybil: cobro de suscripción con Stripe

> Copia en Markdown de la especificación que Mario tiene en un Claude Doc, para que el equipo la vea junto al código. Fecha de la copia: 2026-12-18.
>
> **Pendientes por definir (no implementar hasta que Mario los cierre):**
> - [ ] Facturación CFDI (las facturas de Stripe no son CFDI; hará falta un proveedor aparte que se dispare con cada `invoice.paid`).
> - [ ] Términos de cancelación: plazo y forma.
> - [ ] Cómo se cuentan los usuarios para los límites de cada plan.
>
> **Ya definido:** precios de los tres planes con IVA incluido (los mismos de `index.html`) y reintentos de cobro durante 2 días como máximo antes de suspender.
>
> **Relación con esta página:** hoy `index.html` no cobra; el objeto `PAGO` espera un enlace de pago por plan y moneda, y mientras esté vacío el botón manda al formulario. Con esta especificación el alta y el cobro viven en la app de Zybil (Stripe Checkout con prueba de 15 días y tarjeta obligatoria), así que esos enlaces deberían llevar a la pantalla de registro o de planes de la app, no a un enlace de pago suelto de Stripe.

## Resumen y flujo general

Zybil cobra con Stripe Billing: el cliente se registra con tarjeta, usa el sistema 15 días gratis y Stripe le cobra la primera mensualidad sola al día 15, salvo que cancele antes. Si un cobro falla, Stripe reintenta durante 2 días como máximo; si nunca se paga, la cuenta queda bloqueada hasta que pague.

Regla de oro: **Stripe es la fuente de verdad del cobro y Zybil solo refleja su estado**. Zybil nunca calcula por su cuenta si alguien pagó; lo sabe por los webhooks de Stripe y guarda una copia del estado en su base de datos.

1. El cliente elige plan y entra a Stripe Checkout con tarjeta obligatoria y 15 días de prueba.
2. Stripe crea el cliente y la suscripción en estado `trialing`. Zybil recibe el webhook y da acceso.
3. Faltando 5 días para el cobro, Zybil muestra un aviso con cuenta regresiva solo a quien contrató, administración y finanzas.
4. Faltando 3 días, Stripe manda su propio aviso (evento `customer.subscription.trial_will_end`, y correo si se activa).
5. Día 15: Stripe genera la factura y cobra. Si paga, la suscripción pasa a `active`; si falla, a `past_due` y empieza a reintentar.
6. Si los reintentos se agotan, la suscripción pasa a `canceled` o `unpaid` (según la configuración) y Zybil bloquea el acceso.
7. Cada mes se repite el ciclo de aviso y cobro. El cliente cancela o cambia tarjeta desde el portal de Stripe.

Estados de Stripe y qué hace Zybil con cada uno:

| Estado en Stripe | Significado | Acceso en Zybil |
|---|---|---|
| `trialing` | En los 15 días de prueba | Completo |
| `active` | Pagado y al corriente | Completo |
| `past_due` | Falló el último cobro, Stripe sigue reintentando | Completo con aviso de pago durante 2 días como máximo; después se bloquea |
| `incomplete` | El primer pago necesita acción (por ejemplo 3D Secure) | Solo pantalla de pago |
| `incomplete_expired` | El primer pago nunca se completó | Bloqueado |
| `unpaid` | Se agotaron los reintentos, la suscripción sigue viva pero sin pagar | Bloqueado, puede reactivar pagando |
| `canceled` | Cancelada por el cliente o por falta de pago | Bloqueado, debe suscribirse de nuevo |
| `paused` | Terminó la prueba sin tarjeta (no debería pasar si la tarjeta es obligatoria) | Bloqueado |

## Productos y precios en Stripe

Zybil vende tres planes mensuales con IVA incluido, en pesos para clientes en México y en dólares para clientes fuera de México, como dice la página de Zybil. En Stripe se crea un producto por plan, cada uno con dos precios recurrentes mensuales (MXN y USD), todos con `tax_behavior = inclusive` porque el monto ya incluye IVA. Zybil solo guarda los IDs (`price_...`) en configuración, nunca montos en el código.

| Plan | Límites | MXN al mes | USD al mes | `lookup_key` |
|---|---|---|---|---|
| Emprendedor | Hasta 10 unidades operativas, 15 usuarios | 2,999 | 149 | `emprendedor_mxn`, `emprendedor_usd` |
| Crecimiento | 11 a 20 unidades operativas, 30 usuarios | 4,999 | 249 | `crecimiento_mxn`, `crecimiento_usd` |
| Referente | 21 a 50 unidades operativas, 60 usuarios | 9,999 | 499 | `referente_mxn`, `referente_usd` |
| A la medida | Más de 50 unidades operativas | Cotización | Cotización | Se crea a mano |

- **Moneda:** Zybil elige el precio MXN o USD según el país que el cliente da al registrarse. En Stripe un cliente no mezcla monedas entre suscripciones, así que la moneda queda fija para esa organización. Guardar `plan_key` y `currency` en `subscriptions`.
- **Límites del plan:** una tabla de configuración con unidades y usuarios por `plan_key`. El backend impide dar de alta la unidad operativa o el usuario que pase del límite y muestra a dueño, admin y finanzas "Tu plan permite N; cambia de plan" con botón al portal. Un cambio a un plan menor solo se acepta si las unidades y usuarios activos caben.
- **Piloto:** la página dice que los 15 días son del tamaño del plan Emprendedor. Mientras `status = trialing`, Zybil aplica los límites de Emprendedor aunque el cliente haya elegido otro plan; el primer cobro es el del plan elegido.
- **A la medida:** Mario crea la suscripción en el Dashboard con un precio propio; los mismos webhooks la reflejan en Zybil.
- **Plan anual:** no está en la página. Queda como opción para después: un precio extra por producto con `recurring.interval = year`.
- **Pendiente:** facturación CFDI, términos de cancelación (plazo y forma) y cómo se cuentan los usuarios. Las facturas de Stripe no son CFDI; para emitirlo hará falta un proveedor de facturación aparte que se dispare con cada `invoice.paid`.
- Fija la versión de la API de Stripe en el SDK y en el endpoint del webhook (la misma en ambos), para que los objetos lleguen siempre con la misma forma.

## Alta con prueba de 15 días y tarjeta (Checkout)

El alta usa Stripe Checkout en modo suscripción con tarjeta obligatoria y `trial_period_days = 15`. Así el cliente no paga hoy, pero su tarjeta queda guardada y Stripe cobra solo al terminar la prueba.

Flujo en Zybil:

1. El usuario crea su cuenta en Zybil (organización + primer usuario con rol `owner`).
2. Zybil crea el cliente en Stripe (`customers.create` con correo y nombre de la empresa, y `metadata.organization_id`) y guarda el `stripe_customer_id`.
3. Zybil crea la sesión de Checkout y redirige al usuario a la URL que devuelve Stripe.
4. Al volver a `success_url`, Zybil muestra "Activando tu cuenta" y espera el webhook; **no** da acceso por el solo hecho de volver a esa URL.

Parámetros de la sesión de Checkout:

```
mode = subscription
customer = <stripe_customer_id>
client_reference_id = <organization_id>
line_items[0][price] = <price_id del plan y la moneda elegidos>
line_items[0][quantity] = 1
payment_method_collection = always
subscription_data[trial_period_days] = 15
subscription_data[trial_settings][end_behavior][missing_payment_method] = cancel
subscription_data[metadata][organization_id] = <organization_id>
success_url = https://<dominio>/suscripcion/listo?session_id={CHECKOUT_SESSION_ID}
cancel_url = https://<dominio>/planes
```

- `payment_method_collection = always` hace que la tarjeta sea obligatoria aunque haya prueba. Es lo que hace que funcione "como la App Store".
- `missing_payment_method = cancel` es una red de seguridad: si por algún motivo no quedó tarjeta, la suscripción se cancela al terminar la prueba en vez de quedar colgada.
- Para evitar pruebas repetidas, Zybil guarda `trial_used = true` en la organización y no vuelve a ofrecer los 15 días a la misma organización (ni al mismo RFC o correo, si se decide así).
- Stripe también ofrece un objeto nuevo llamado Trial Offer, pero hoy Checkout no lo admite fuera de una vista previa privada. Por eso se usa `trial_period_days`, que sigue funcionando y es el camino documentado para Checkout.
- La fecha en que termina la prueba viene en `subscription.trial_end` (timestamp Unix en UTC).

## Base de datos: tablas y campos

La suscripción pertenece a la organización (el taller), no a un usuario. Se necesitan cuatro tablas; los nombres son sugeridos y se adaptan al esquema actual de Zybil.

**`organizations`** (la cuenta del taller)

| Campo | Tipo | Uso |
|---|---|---|
| `id` | uuid | Llave primaria |
| `name` | texto | Nombre del taller |
| `timezone` | texto | Zona horaria IANA, por ejemplo `America/Monterrey`. Se usa para la cuenta regresiva |
| `stripe_customer_id` | texto, único | `cus_...` |
| `billing_owner_user_id` | uuid | Usuario que contrató (el que pasó por Checkout) |
| `trial_used` | booleano | Ya usó su prueba gratis |

**`users`** (ya existe; se agrega el rol)

| Campo | Tipo | Uso |
|---|---|---|
| `organization_id` | uuid | A qué taller pertenece |
| `role` | enum | `owner`, `admin`, `finance`, `user` (operador, almacén, etc.) |

**`subscriptions`** (una fila por suscripción de Stripe; la organización usa la más reciente)

| Campo | Tipo | Uso |
|---|---|---|
| `id` | uuid | Llave primaria |
| `organization_id` | uuid | Dueño |
| `stripe_subscription_id` | texto, único | `sub_...` |
| `stripe_price_id` | texto | Plan y moneda |
| `status` | texto | Copia exacta del estado de Stripe (`trialing`, `active`, `past_due`, `unpaid`, `canceled`, `incomplete`, `incomplete_expired`, `paused`) |
| `trial_end` | timestamp UTC, nulo | Fin de la prueba |
| `current_period_end` | timestamp UTC | Próxima fecha de cobro. Se lee de `items.data[0].current_period_end` (desde la API 2025-03-31 ya no está en la suscripción) |
| `cancel_at_period_end` | booleano | El cliente pidió cancelar al final del periodo |
| `canceled_at` | timestamp UTC, nulo | Cuándo se canceló |
| `last_payment_error` | texto, nulo | Motivo del último cobro fallido, para mostrarlo en el aviso |
| `next_payment_attempt` | timestamp UTC, nulo | Próximo reintento de Stripe (viene en la factura) |
| `stripe_event_created` | timestamp UTC | Fecha del último evento aplicado, para no pisar datos nuevos con eventos viejos |
| `updated_at` | timestamp | Auditoría |

Campos extra en `subscriptions` para el periodo de gracia de 2 días: `payment_failed_at` (timestamp UTC, nulo: primer cobro fallido del periodo) y `grace_ends_at` (timestamp UTC, nulo: momento en que Zybil bloquea si no se ha pagado).

**`stripe_webhook_events`** (idempotencia)

| Campo | Tipo | Uso |
|---|---|---|
| `event_id` | texto, llave primaria | `evt_...` |
| `type` | texto | Tipo de evento |
| `received_at` | timestamp | Cuándo llegó |
| `processed_at` | timestamp, nulo | Cuándo se terminó de procesar |
| `payload` | json | Evento completo, para depurar |

- Stripe puede mandar el mismo evento más de una vez y en desorden. Antes de procesar, Zybil inserta el `event_id`; si ya existe, responde 200 y no hace nada.
- Para el orden: si `event.created` es más viejo que `stripe_event_created` de la fila, no se sobrescribe el estado. Lo más seguro es, al recibir cualquier evento de suscripción, volver a pedir la suscripción a Stripe (`subscriptions.retrieve`) y guardar lo que diga en ese momento.

## Webhooks: eventos y qué hace cada uno

Zybil expone un solo endpoint, por ejemplo `POST /webhooks/stripe`, registrado en el Dashboard de Stripe con estos eventos. Toda la lógica de acceso depende de lo que este endpoint guarde.

Verificación de firma (obligatoria):

1. Leer el cuerpo **crudo** de la petición (sin parsear el JSON antes).
2. Validar con la librería oficial: `stripe.webhooks.constructEvent(rawBody, header['Stripe-Signature'], STRIPE_WEBHOOK_SECRET)` (o su equivalente en el lenguaje de Zybil).
3. Si la firma no es válida, responder 400 y no procesar.
4. Si es válida, registrar el `event.id` en `stripe_webhook_events` y responder 200 rápido (en menos de unos segundos). Lo pesado se hace en una cola o tarea en segundo plano.

En modo en vivo, si el endpoint no responde bien, Stripe reintenta hasta 3 días y **no cobra la factura de renovación mientras no reciba respuesta correcta a `invoice.created`** (la retrasa hasta 72 horas). Por eso el endpoint tiene que contestar 200 a todo lo que reciba, aunque no lo use.

| Evento | Cuándo llega | Qué hace Zybil |
|---|---|---|
| `checkout.session.completed` | El cliente terminó Checkout | Liga `client_reference_id` (organización) con `customer` y `subscription`. Crea o actualiza la fila en `subscriptions` y marca `trial_used = true` |
| `customer.subscription.created` | Se creó la suscripción | Guarda `status`, `trial_end`, `current_period_end`, `price` |
| `customer.subscription.updated` | Cualquier cambio: fin de prueba, renovación, cambio de plan, paso a `past_due`, `unpaid`, cancelación programada | Vuelve a guardar todos los campos de la suscripción. Es el evento que mueve el acceso |
| `customer.subscription.deleted` | La suscripción terminó (cancelada por el cliente o por falta de pago) | `status = canceled`, guarda `canceled_at`, bloquea |
| `customer.subscription.trial_will_end` | Por defecto 3 días antes de que termine la prueba (configurable en el Dashboard) | Revisa que haya tarjeta guardada. Si no la hay, manda aviso a los roles de cobro. Opcional: correo propio de Zybil |
| `invoice.upcoming` | Unos días antes de cada renovación; los días se configuran en el Dashboard ("Upcoming renewal events") | Opcional: correo propio de "se cobrará el día X". El aviso en pantalla no depende de este evento |
| `invoice.paid` | Se pagó una factura | Consulta la suscripción y, si está `active`, limpia `last_payment_error` y quita cualquier aviso de pago (también borra payment_failed_at y grace_ends_at) |
| `invoice.payment_failed` | Falló un cobro | Guarda `last_payment_error` y `next_payment_attempt`. Si es el primer fallo del periodo, guarda payment_failed_at y grace_ends_at. Activa el aviso de pago fallido con cuenta regresiva para los roles de cobro |
| `invoice.payment_action_required` | El banco pide autenticación (3D Secure) | Muestra a los roles de cobro un botón para completar el pago (`hosted_invoice_url` de la factura) |

- Para saber a qué suscripción pertenece una factura, con la API 2025-03-31 o posterior se usa `invoice.parent.subscription_details.subscription` (el campo `invoice.subscription` ya no existe en esas versiones).
- Recomendado también escuchar `charge.dispute.created` y `charge.refunded` para enterarse de contracargos; no afectan el acceso de forma automática.

## Reglas de acceso, gracia, bloqueo y reactivación

Zybil decide el acceso en cada petición (o al iniciar sesión y cada vez que se refresca el token) leyendo `subscriptions.status` de su propia base de datos, nunca llamando a Stripe en cada clic.

```
función acceso(org):
  sub = suscripción más reciente de org
  si sub es nula: → pantalla de planes
  según sub.status:
    trialing, active      → acceso completo
    past_due              → acceso completo + aviso de pago fallido si ahora < grace_ends_at; si ya pasó → bloqueo
    incomplete            → solo pantalla "Completa tu pago"
    unpaid, paused        → bloqueo: pantalla "Cuenta suspendida" con botón de pago
    canceled, incomplete_expired → bloqueo: pantalla de planes para suscribirse de nuevo
```

Configuración en Stripe (Dashboard → Billing → configuración de suscripciones y correos):

- **Reintentos:** desactivar Smart Retries (su plazo más corto es de 1 semana) y usar reglas propias en Billing → Revenue recovery → Retries: reintento 1 a 1 día del cobro fallido y reintento 2 a 1 día del anterior. Así el último intento cae a los 2 días, como pidió Mario.
- **Qué pasa al agotar reintentos:** elegir "marcar la suscripción como no pagada" (`unpaid`). Así se conserva la suscripción y el cliente se reactiva pagando la factura pendiente, sin volver a suscribirse. La alternativa "cancelar" obliga a crear una suscripción nueva.
- **Correos de Stripe:** activar el correo de pago fallido y el de tarjeta por vencer. Activar el recordatorio de fin de prueba (Stripe lo manda 7 días antes de que termine la prueba y lo piden las redes de tarjetas para pruebas con cobro automático).

Periodo de gracia de 2 días: con el primer `invoice.payment_failed` del periodo, Zybil guarda `payment_failed_at` y `grace_ends_at = payment_failed_at + 2 días + 3 horas` (el margen deja llegar el resultado del segundo reintento). Mientras `status = past_due` y no haya pasado `grace_ends_at`, todos siguen trabajando y los roles de cobro ven el aviso rojo con cuenta regresiva.

Al pasar `grace_ends_at`, Zybil bloquea a toda la organización **aunque el evento de Stripe que la pasa a `unpaid` todavía no haya llegado**. Ese evento confirma el bloqueo, pero no lo decide. Si llega `invoice.paid`, se borran ambos campos y el acceso vuelve.

Bloqueo:

- Ningún dato se borra. El bloqueo es solo de acceso; los datos del taller se conservan.
- La pantalla de bloqueo para `owner`, `admin` y `finance` muestra el botón "Pagar ahora" (abre el portal de cliente o el `hosted_invoice_url` de la factura abierta).
- Los demás usuarios ven: "La cuenta de tu taller está suspendida. Pide a tu administrador que actualice el pago." Sin montos.

Reactivación: cuando el cliente paga la factura pendiente, Stripe manda `invoice.paid` y `customer.subscription.updated` con `status = active`. El webhook actualiza la fila y el acceso vuelve solo, sin intervención manual.

Cancelación por el cliente: si cancela desde el portal, por defecto queda `cancel_at_period_end = true` y conserva el acceso hasta `current_period_end`. Ese día llega `customer.subscription.deleted` y se bloquea.

## Portal de cliente

Para cancelar, cambiar tarjeta, cambiar de plan o descargar facturas, Zybil no construye pantallas propias: usa el portal de cliente de Stripe.

1. Configurar el portal una vez en el Dashboard (Billing → Portal de cliente): permitir actualizar método de pago, ver facturas, cancelar suscripción (al final del periodo) y cambiar entre los tres planes de la misma moneda.
2. En Zybil, el botón "Administrar suscripción" llama al backend, que crea una sesión con `billing_portal.sessions.create` (`customer = stripe_customer_id`, `return_url = https://<dominio>/configuracion/suscripcion`) y redirige a la URL que devuelve Stripe.
3. Ese botón solo existe para `owner`, `admin` y `finance`. El backend también valida el rol; ocultar el botón no basta.
4. Todo lo que el cliente cambie en el portal regresa a Zybil por los mismos webhooks (`customer.subscription.updated` y `customer.subscription.deleted`).

## Aviso de pago y cuenta regresiva

Cuando falten 5 días o menos para un cobro, Zybil muestra un aviso con cuenta regresiva de días, y **solo** lo ven el usuario que contrató, los administradores y el rol de finanzas. Los operadores y demás usuarios nunca ven montos ni avisos de cobro.

Quién lo ve:

- El usuario cuyo id es `organizations.billing_owner_user_id` (quien contrató).
- Usuarios con `role = owner` o `role = admin`.
- Usuarios con `role = finance`.
- Nadie más. La regla se aplica en el backend: el endpoint del aviso responde `show: false` a cualquier otro rol, aunque el frontend lo pida.

Qué fecha se cuenta:

| Situación | Fecha objetivo | Tipo de aviso |
|---|---|---|
| `status = trialing` | `trial_end` | Fin de prueba y primer cobro |
| `status = active` y `cancel_at_period_end = false` | `current_period_end` | Renovación mensual o anual |
| `status = active` y `cancel_at_period_end = true` | `current_period_end` | Fin de acceso (no hay cobro) |
| `status = past_due` | grace_ends_at | Aviso rojo con cuenta regresiva a la suspensión |

Cálculo de días (en la zona horaria del taller, por días de calendario, no por horas):

```
tz = organizations.timezone  (si está vacía: America/Monterrey)
hoy_local = fecha(ahora, tz)
cobro_local = fecha(fecha_objetivo_utc, tz)
dias = cobro_local - hoy_local   (en días enteros)
mostrar si 0 <= dias <= 5
```

Se calcula cada vez que se carga la pantalla, a partir de las fechas guardadas; no depende de que llegue un evento ese día. En cuanto Stripe cobra, `invoice.paid` y `customer.subscription.updated` mueven `current_period_end` al siguiente periodo y el aviso desaparece solo.

Mensajes sugeridos (monto y tarjeta salen de la suscripción y del método de pago guardado):

| Días | Prueba (`trialing`) | Renovación (`active`) |
|---|---|---|
| 5 a 2 | Tu prueba gratis termina en **N días**. El {fecha} se cobrarán {monto} a tu tarjeta terminación {1234}. | Tu suscripción se renueva en **N días**. El {fecha} se cobrarán {monto} a tu tarjeta terminación {1234}. |
| 1 | Tu prueba gratis termina **mañana**. Se cobrarán {monto} a tu tarjeta terminación {1234}. | Tu suscripción se renueva **mañana** por {monto}. |
| 0 | Tu prueba gratis termina **hoy**. Hoy se cobrarán {monto}. | Hoy se cobra tu renovación de {monto}. |

- Botones en el aviso: "Administrar suscripción" (portal de cliente) y, en la prueba, "Cancelar antes del cobro" (también lleva al portal).
- Del día 5 al 2 el aviso se puede cerrar, pero vuelve a aparecer al día siguiente (guardar la fecha de cierre por usuario). Los días 1 y 0 no se puede cerrar.
- Con `cancel_at_period_end = true`: "Tu suscripción termina en N días. Después de esa fecha tu equipo ya no podrá entrar." con botón "Reactivar" (portal).
- Pago fallido (`past_due`): aviso rojo con cuenta regresiva hasta grace_ends_at (2 días, mañana, hoy): "No pudimos cobrar tu suscripción ({motivo}). Actualiza tu tarjeta para que tu equipo no pierda el acceso. Si no se paga, la cuenta se suspende en N días (o: mañana / hoy a las {hora}). Siguiente intento de cobro: {next_payment_attempt}." Botón "Actualizar tarjeta". Se muestra a los mismos roles hasta que llegue `invoice.paid`.
- Para el monto y la tarjeta, guardar en `subscriptions` dos campos extra al procesar webhooks: `amount` (de `items.data[0].price.unit_amount`, en centavos) y `card_last4` / `card_brand` (del método de pago por defecto). Así el aviso no consulta a Stripe en cada carga.

Endpoint sugerido: `GET /api/billing/notice` devuelve `{ show, kind, days_left, target_date, amount, currency, card_last4 }` con `kind` en `trial_ending`, `renewal`, `ending`, `payment_failed`.

## Pruebas

Todo se prueba primero en modo de prueba de Stripe (llaves `sk_test_...`), con tarjetas de prueba y relojes de prueba (test clocks) para adelantar el tiempo sin esperar 15 días.

Webhooks en local con Stripe CLI:

```
stripe login
stripe listen --forward-to localhost:3000/webhooks/stripe
# copiar el whsec_... que imprime a STRIPE_WEBHOOK_SECRET
stripe trigger customer.subscription.trial_will_end
stripe trigger invoice.payment_failed
```

Tarjetas de prueba útiles:

- `4242 4242 4242 4242`: cobro exitoso.
- `4000 0000 0000 0341`: se guarda bien pero falla al cobrar después (ideal para probar el fin de prueba con pago fallido).
- `4000 0025 0000 3155`: pide autenticación 3D Secure.

Casos con test clock (Dashboard → Billing → Test clocks, o la API `test_helpers.test_clocks`): crear un cliente ligado al reloj, suscribirlo con 15 días de prueba y adelantar el reloj.

| Caso | Cómo | Resultado esperado |
|---|---|---|
| Prueba normal | Alta con 4242, adelantar 10 días | `trialing`, aviso con 5 días solo para dueño, admin y finanzas |
| Roles | Entrar como operador el día 10 | Sin aviso; el endpoint responde `show: false` |
| Cuenta regresiva | Adelantar día por día del 10 al 15 | 5, 4, 3, 2, mañana, hoy |
| Primer cobro | Adelantar a día 15 | `invoice.paid`, `active`, aviso desaparece, `current_period_end` un mes adelante |
| Cobro fallido | Alta con 0341, adelantar a día 15 | `past_due`, aviso rojo con cuenta regresiva de 2 días, acceso sigue |
| Agotar reintentos | Adelantar 1 día y luego otro día después del fallo (o pasar grace_ends_at sin evento de Stripe) | `unpaid`, toda la organización bloqueada |
| Reactivar | Cambiar a 4242 en el portal y pagar la factura | `active`, acceso vuelve solo |
| Cancelar | Cancelar desde el portal en la prueba | Acceso hasta `trial_end`, luego `canceled` y bloqueo, sin cobro |
| Renovación | Adelantar a 5 días antes del segundo mes | Aviso de renovación con 5 días |
| Duplicados | Reenviar un evento desde el Dashboard | Se ignora, sin cambios dobles |
| Firma inválida | POST al endpoint sin firma | 400, nada se procesa |
| Zona horaria | Taller con otra zona, cobro cerca de medianoche UTC | Los días cuentan por fecha local del taller |

## Lista de verificación final

- [ ] Tres planes (Emprendedor, Crecimiento, Referente) con precio mensual en MXN y USD, IVA incluido, en modo de prueba y luego en vivo, con `lookup_key`
- [ ] Versión de API de Stripe fijada igual en el SDK y en el endpoint del webhook
- [ ] Tablas `organizations` (con `stripe_customer_id`, `billing_owner_user_id`, `timezone`, `trial_used`), `users.role`, `subscriptions` y `stripe_webhook_events`
- [ ] Checkout con `payment_method_collection = always` y `trial_period_days = 15`
- [ ] Acceso no se da al volver de Checkout, solo al llegar el webhook
- [ ] Endpoint de webhook con verificación de firma, idempotencia y respuesta 200 rápida a todos los eventos
- [ ] Eventos registrados: `checkout.session.completed`, `customer.subscription.created`, `customer.subscription.updated`, `customer.subscription.deleted`, `customer.subscription.trial_will_end`, `invoice.paid`, `invoice.payment_failed`, `invoice.payment_action_required`, `invoice.upcoming`
- [ ] `current_period_end` leído de los items de la suscripción y la factura ligada por `parent.subscription_details.subscription`
- [ ] Regla de acceso por estado y límites de unidades y usuarios por plan aplicados en el backend
- [ ] Smart Retries desactivado, reglas propias de 2 reintentos (día 1 y día 2) y suscripción marcada como `unpaid` al agotar reintentos
- [ ] Correos de Stripe activados: recordatorio de fin de prueba, pago fallido y tarjeta por vencer
- [ ] Portal de cliente configurado y botón visible solo para dueño, admin y finanzas (validado también en el backend)
- [ ] Aviso con cuenta regresiva de 5 a 0 días, en la zona horaria del taller, solo para quien contrató, admin y finanzas
- [ ] Aviso rojo con cuenta regresiva, bloqueo propio al pasar grace_ends_at y pantalla de cuenta suspendida
- [ ] Todos los casos de la tabla de pruebas pasan con test clocks
- [ ] Llaves en vivo y `whsec_` de producción en variables de entorno, nunca en el código

Preguntas abiertas para Mario: facturación CFDI, términos de cancelación y cómo se cuentan los usuarios. Ya definido: precios de los tres planes con IVA incluido (tomados de la página de Zybil) y reintentos durante 2 días como máximo antes de suspender.

Fuentes consultadas (documentación oficial de Stripe): [webhooks de suscripciones](https://docs.stripe.com/billing/subscriptions/webhooks), [pruebas gratis con trial_period_days y Checkout](https://docs.stripe.com/billing/subscriptions/trials/free-trials), [Trial Offers](https://docs.stripe.com/billing/subscriptions/trials), [cambio de current_period_end a los items](https://docs.stripe.com/changelog/basil/2025-03-31/deprecate-subscription-current-period-start-and-end).

