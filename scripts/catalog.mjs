// Codex's legacy type renderer replaces argument fields with the type of
// condition-only branches. Keep these constraints, guarded by the same object
// type. Do not touch alternative payload shapes or schemas with other guards.
function forDeclaration(schema,depth=0) {
  if (!schema || typeof schema!=='object' || Array.isArray(schema) || depth>24) return schema;
  if (schema.type==='array' && schema.items) {
    const items=forDeclaration(schema.items,depth+1);
    return items===schema.items ? schema : {...schema,items};
  }
  if (schema.type!=='object' || !schema.properties) return schema;
  let result=schema;
  for (const [key,child] of Object.entries(schema.properties)) {
    const field=forDeclaration(child,depth+1);
    if (field===child) continue;
    if (result===schema) result={...schema,properties:{...schema.properties}};
    result.properties[key]=field;
  }
  if (['if','then','else','oneOf'].some(key=>Object.hasOwn(schema,key))) return result;
  if (!schema.anyOf && Array.isArray(schema.allOf) && schema.allOf.length &&
      schema.allOf.every(rule=>rule && Object.hasOwn(rule,'if') && Object.hasOwn(rule,'then') &&
        Object.keys(rule).every(key=>['if','then','else'].includes(key)))) {
    const {allOf,...fields}=result;
    return allOf.length===1 ? {...fields,...allOf[0]} : {...fields,if:{type:'object'},then:{allOf}};
  }
  if (!schema.allOf && Array.isArray(schema.anyOf) && schema.anyOf.length &&
      schema.anyOf.every(rule=>rule && Object.keys(rule).length===1 && Array.isArray(rule.required))) {
    const {anyOf,...fields}=result;
    return {...fields,if:{type:'object'},then:{anyOf}};
  }
  return result;
}

// Keep the complete shared rate-limit note on the guide. Remove only the
// identical trailing note from other tools. All per-tool instructions,
// examples, billing fields and input/output previews stay with their tools.
function sharedNote(tools) {
  const guide=tools.find(t=>t.name==='polaris_catalog')?.description;
  const status=tools.find(t=>t.name==='polaris_source_status')?.description;
  if (typeof guide!=='string' || typeof status!=='string') return '';
  const marker=guide.indexOf('QPS');
  if (marker<0) return '';
  const start=guide.lastIndexOf('。',marker);
  if (start<0) return '';
  const tail=guide.slice(start+1);
  return tail.includes('agent_guide.query_rate_limits') && tail.includes('retry_after_ms') &&
    status.endsWith(tail) ? tail : '';
}

export function forCodex(tools) {
  const note=sharedNote(tools);
  return tools.map(tool=>{
    const inputSchema=forDeclaration(tool.inputSchema);
    const text=tool.description;
    const shortened=note && tool.name!=='polaris_catalog' && typeof text==='string' &&
      text.length>note.length && text.endsWith(note);
    if (!shortened && inputSchema===tool.inputSchema) return tool;
    return {...tool,inputSchema,...(shortened?{description:text.slice(0,-note.length).trimEnd()}:{})};
  });
}
