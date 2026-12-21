'use strict';

/**
 * Vista Biblioteca: explorador de lo que ya vive en FreeFrame.
 *
 * Se navega como un explorador de archivos:
 *   Mi biblioteca -> proyecto -> carpeta(s) -> video
 * Los proyectos se muestran como carpetas porque para quien usa la app
 * son exactamente eso: el primer nivel donde guarda sus videos.
 *
 * La barra lateral repite esa jerarquia en forma de arbol para poder saltar
 * a cualquier carpeta sin volver atras paso por paso, y el contenido queda
 * a la derecha con su propia barra de vista, filtro y orden.
 *
 * Soltar videos encima tambien se resuelve aqui: se validan, se encolan en la
 * cola global y el progreso se sigue en el panel de actividad. Antes el aviso
 * viajaba a Historial, que era quien decidia que hacer con esos archivos; al
 * retirar esa pestaña el flujo se quedo en la vista que el usuario tiene
 * delante, que es ademas la que sabe en que proyecto y carpeta se solto.
 *
 * Este archivo es solo la puerta de entrada: la vista vive repartida en
 * ./library/ y aqui se expone lo unico que el resto de la app necesita.
 * Importar `./library/wiring.js` es lo que engancha los eventos del panel.
 */

import './library/wiring.js';

export { openSearchResult } from './library/navigate.js';
export { load, onShow, onHide } from './library/lifecycle.js';
export { setCompactDragImage } from './library/drag-drop.js';
