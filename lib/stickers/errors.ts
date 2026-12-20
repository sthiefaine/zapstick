const NATIVE=[TypeError,RangeError,SyntaxError,ReferenceError,EvalError,URIError];
/** The text of an error this app raised itself, already written for the person
 * reading it. A browser's own exception is neither translated nor meaningful to
 * them (Safari: "The object can not be found here."): they get `fallback`. */
export function ownMessage(error:unknown,fallback:string):string{
 if(!(error instanceof Error)||!error.message)return fallback;
 if(typeof DOMException!=='undefined'&&error instanceof DOMException)return fallback;
 return NATIVE.some(type=>error instanceof type)?fallback:error.message;
}
