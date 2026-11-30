// Generate a self-contained host adapter for fixed, non-shared numeric
// typed-array snapshots. The raw CIR/C ABI still receives Float64 lanes.
export const typedSnapshotSource=String.raw`
const typedConstructors={Uint8Array,Uint16Array,Uint32Array,Int8Array,Int16Array,Int32Array,Float32Array};
const typedProto=Object.getPrototypeOf(Uint8Array.prototype);
const typedLength=Object.getOwnPropertyDescriptor(typedProto,'length').get;
const typedBuffer=Object.getOwnPropertyDescriptor(typedProto,'buffer').get;
const isResizable=Object.getOwnPropertyDescriptor(ArrayBuffer.prototype,'resizable')?.get;
function typedBorrow(v,type){
 const ctor=typedConstructors[type];
 if(!ctor||!v||types.isProxy(v)||!types["is"+type]?.(v)||Object.getPrototypeOf(v)!==ctor.prototype||
    Object.hasOwn(v,Symbol.iterator)||Object.hasOwn(v,'length'))throw new TypeError('AXS typed snapshot requires a plain numeric typed array');
 const buffer=typedBuffer.call(v);
 if(!types.isArrayBuffer(buffer)||isResizable?.call(buffer))throw new TypeError('AXS typed snapshot requires a fixed non-shared buffer');
 new Uint8Array(buffer,0,0); // rejects detached backing stores
 const n=typedLength.call(v);
 if(n>10000000)throw new RangeError('AXS typed snapshot capacity');
 return v;
}
function typedSnapshot(v,type){
 const checked=typedBorrow(v,type);return new Float64Array(checked);
}
`;
