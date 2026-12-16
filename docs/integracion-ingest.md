# Integración Ingest: estado de desarrollo

Esta integración está incompleta y no debe sustituir al servicio Ingest desplegado.
Electron prepara el HLS localmente; la API no transcodifica videos.

La búsqueda, la papelera y restauración de proyectos, las miniaturas y las rutas de
subida están implementadas en FastAPI. La emisión de URLs PUT está desactivada por
defecto: `HLS_INGEST_ALLOW_UNSAFE_PUT=true` solo habilita el protocolo experimental
para entornos aislados y clientes de confianza, nunca garantiza seguridad de producción.
Las firmas siguen siendo válidas tras finalizar o abortar y permiten sobrescrituras;
el tamaño de las miniaturas solo se comprueba después de subirlas. Las cargas se
rechazan si hay una cuota de almacenamiento o límite de tamaño configurado.
Al finalizar se comprueba el grafo HLS VOD compatible y que sus segmentos existan,
pero no se decodifica el vídeo ni se garantiza que los objetos sigan inmutables.
La prueba local con S3 confirmó que una URL anterior puede sobrescribir un objeto
después de finalizar: esta opción no es apta para clientes no confiables.

La web dispone de una ruta separada para subir portadas JPEG, PNG o WebP (máximo
10 MB y 20 millones de píxeles). La API exige permisos de editor, valida y convierte
la imagen a JPEG y conserva el historial; no habilita firmas PUT directas. Si una
confirmación de base de datos falla de forma ambigua puede quedar un objeto huérfano;
no se borra automáticamente para evitar eliminar una portada que sí se haya guardado.

Las purgas de assets, carpetas y proyectos, y la eliminación de huérfanos aún no
están integradas. El sidecar anterior puede haber marcado elementos como purgados
retrocediendo su fecha de eliminación; esa fecha no demuestra que sus objetos hayan
sido eliminados. Las listas `purged_asset_ids` y `purged_folder_ids` de la API
integrada están vacías, por lo que Electron puede volver a mostrar esos elementos.
No usar esta implementación para reemplazar el sidecar hasta reconciliar esos datos.

La migración de historial de miniaturas no borra una tabla existente y no la elimina
en downgrade. Antes de aplicarla a cualquier entorno, revisar la cadena Alembic y el
esquema real: el entorno Dokploy anteriormente llamado test comparte base y bucket
con producción. No arrancar allí el Compose con migraciones automáticas sin un plan
revisado y autorización de despliegue. Pruebas destructivas solo en PostgreSQL y S3
aislados.
