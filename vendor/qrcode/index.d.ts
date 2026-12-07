export default class QRCode { constructor(version:number,errorCorrectionLevel:number); addData(value:string):void; make():void; isDark(row:number,column:number):boolean; getModuleCount():number; }
