import {SUPPORTED_LOCALES,type Locale} from './config';

/** What the app says when something loads, waits or fails on a phone: the
 * states of the preview, the storage indicator and the hints of the tools. */
// French, English, Brazilian Portuguese, Spanish, German, Chinese, Japanese, Russian.
type Row=readonly [string,string,string,string,string,string,string,string];
const previewRows:readonly Row[]=[
 ['Touche pour lire','Tap to play','Toque para reproduzir','Toca para reproducir','Zum Abspielen tippen','点按播放','タップして再生','Нажми, чтобы воспроизвести'],
 ['Ce média met trop de temps à s’afficher.','This media is taking too long to appear.','Esta mídia está demorando demais para aparecer.','Este archivo tarda demasiado en mostrarse.','Diese Datei braucht zu lange, um angezeigt zu werden.','此媒体显示时间过长。','このメディアの表示に時間がかかりすぎています。','Медиа слишком долго не появляется.'],
 ['Aperçu de la timeline indisponible.','Timeline preview unavailable.','Prévia da linha do tempo indisponível.','Vista previa de la línea de tiempo no disponible.','Vorschau der Zeitleiste nicht verfügbar.','时间轴预览不可用。','タイムラインのプレビューを表示できません。','Предпросмотр шкалы времени недоступен.'],
];
const storageRows:readonly Row[]=[
 ['Enregistrement impossible sur cet appareil.','Could not save on this device.','Não foi possível salvar neste dispositivo.','No se pudo guardar en este dispositivo.','Speichern auf diesem Gerät nicht möglich.','无法保存在此设备上。','この端末に保存できません。','Не удалось сохранить на этом устройстве.'],
 ['Ta collection n’a pas pu être ouverte.','Your collection could not be opened.','Não foi possível abrir sua coleção.','No se pudo abrir tu colección.','Deine Sammlung konnte nicht geöffnet werden.','无法打开你的收藏。','コレクションを開けませんでした。','Не удалось открыть твою коллекцию.'],
 ['Si tu as une copie, restaure-la.','If you have a backup, restore it.','Se você tem uma cópia, restaure-a.','Si tienes una copia, restáurala.','Wenn du eine Sicherung hast, stelle sie wieder her.','如果你有备份，请恢复它。','バックアップがある場合は、復元してください。','Если у тебя есть копия, восстанови её.'],
];
const allRows=[...previewRows,...storageRows];
export const resilienceSources=allRows.map(row=>row[0]);
export const resilienceTranslations=Object.fromEntries(SUPPORTED_LOCALES.map((locale,index)=>[locale,Object.fromEntries(allRows.map(row=>[row[0],row[index]]))])) as Record<Locale,Record<string,string>>;
