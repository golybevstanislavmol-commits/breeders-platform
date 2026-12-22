const {randomUUID:id}=require('node:crypto');
module.exports=function fakeInvoice(){
 let version=0;
 const api={creates:0,patches:0,posts:0,
  find:async key=>api.x?.ДокументОснование===key?[structuredClone(api.x)]:[],
  create:async d=>{
   api.creates++;
   api.x={...structuredClone(d),Ref_Key:id(),Number:'UT-INV-1',DataVersion:String(++version),Posted:false};
  },
  patch:async(k,d)=>{
   if(k!==api.x.Ref_Key)throw Error('wrong invoice');
   api.patches++;
   Object.assign(api.x,structuredClone(d),{DataVersion:String(++version)});
  },
  post:async k=>{
   if(k!==api.x.Ref_Key)throw Error('wrong invoice');
   api.posts++;
   Object.assign(api.x,{Posted:true,DataVersion:String(++version)});
  }
 };
 return api;
};
