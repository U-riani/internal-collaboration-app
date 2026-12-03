import test from "node:test";
import assert from "node:assert/strict";
import { formSchema, validateForm } from "../src/lib/approval-form.js";
import { fileFieldIds, planFileLinks, validateLinkedFiles, updateFileLinks } from "../src/lib/approval-file-fields.js";
const ids = Array.from({length:12}, (_,i)=>"11111111-1111-4111-8111-"+String(i).padStart(12,"0"));
const schema = formSchema.parse({
 kind: {type:"select",label:"Kind",options:["A","B"]},
 evidence: {type:"file",label:"Evidence",required:true,visibleWhen:{fieldKey:"kind",operator:"equals",value:"A"}},
 extra: {type:"file",label:"Extra"},
});
test("required, optional, conditional and multiple file values",()=>{
 assert.doesNotThrow(()=>validateForm(schema,{kind:"B"}));
 assert.doesNotThrow(()=>validateForm(schema,{kind:"A"},{draft:true}));
 assert.throws(()=>validateForm(schema,{kind:"A"}),/required/);
 assert.throws(()=>validateForm(schema,{kind:"A",evidence:[]}),/required/);
 assert.doesNotThrow(()=>validateForm(schema,{kind:"A",evidence:ids.slice(0,10)}));
 for(const evidence of [ids[0],["fake"],[ids[0],ids[0]],ids.slice(0,11)]) assert.throws(()=>validateForm(schema,{kind:"A",evidence}),/invalid value/);
 assert.throws(()=>validateForm(schema,{kind:"B",evidence:[ids[0]]}),/hidden/);
 assert.throws(()=>formSchema.parse({file:{type:"file",label:"File",validationRegex:".*"}}));
});
test("removal preserves general and previous review attachments",()=>{
 const item={data:{evidence:[ids[0],ids[1]]},workflowSnapshot:{roundData:{evidence:[ids[0]]}},rounds:[{data:{evidence:[ids[2]]}}],attachments:ids.slice(0,4).map(fileId=>({fileId}))};
 assert.deepEqual(planFileLinks(item,schema,{kind:"B",extra:[ids[4]]}),{add:[ids[4]],remove:[ids[1]],next:[ids[4]]});
 assert.throws(()=>planFileLinks(item,schema,{extra:[ids[3]]}),/general attachment/);
 assert.deepEqual(fileFieldIds(schema,{evidence:[ids[0]],extra:[ids[0],ids[1]]}),ids.slice(0,2));
});
test("submission rejects unlinked and other-user files",async()=>{
 await assert.rejects(validateLinkedFiles({}, {id:"owner"},[ids[0]],[]),/Attach each file/);
 const prisma={fileObject:{findMany:async()=>[{id:ids[0],uploadedById:"another",scanStatus:"CLEAN"}]}};
 await assert.rejects(validateLinkedFiles(prisma,{id:"owner"},[ids[0]],[ids[0]]),/Attach only files/);
 prisma.fileObject.findMany=async()=>[{id:ids[0],uploadedById:"owner",scanStatus:"CLEAN"}];
 await assert.doesNotReject(validateLinkedFiles(prisma,{id:"owner"},[ids[0]],[ids[0]]));
});
test("edit checks ownership before writing links",async()=>{
 const tx={fileObject:{findMany:async()=>[]},approvalAttachment:{createMany:async()=>assert.fail("must not link")}};
 await assert.rejects(updateFileLinks(tx,{id:"owner"},{id:"request",data:{},attachments:[]},schema,{extra:[ids[0]]}),/Attach only files/);
});
