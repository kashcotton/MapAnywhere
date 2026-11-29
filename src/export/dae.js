const esc = (s) => String(s).replace(/[<>&"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' }[c]));
const fmt = (arr, prec = 4) => {
  const out = new Array(arr.length);
  for (let i = 0; i < arr.length; i++) out[i] = +arr[i].toFixed(prec);
  return out.join(' ');
};

export function writeDAE(meshes, matTextures = {}) {
  const mats = [...new Set(meshes.map((m) => m.material))];
  const parts = [];
  parts.push(`<?xml version="1.0" encoding="utf-8"?>
<COLLADA xmlns="http://www.collada.org/2005/11/COLLADASchema" version="1.4.1">
  <asset><contributor><authoring_tool>MapAnywhere</authoring_tool></contributor><unit name="meter" meter="1"/><up_axis>Z_UP</up_axis></asset>
  <library_images>`);
  for (const m of mats) if (matTextures[m]) parts.push(`    <image id="${esc(m)}-img" name="${esc(m)}-img"><init_from>${esc(matTextures[m])}</init_from></image>`);
  parts.push('  </library_images>\n  <library_effects>');
  for (const m of mats) {
    const tex = matTextures[m];
    parts.push(`    <effect id="${esc(m)}-fx"><profile_COMMON>${tex ? `
      <newparam sid="${esc(m)}-surf"><surface type="2D"><init_from>${esc(m)}-img</init_from></surface></newparam>
      <newparam sid="${esc(m)}-samp"><sampler2D><source>${esc(m)}-surf</source></sampler2D></newparam>` : ''}
      <technique sid="common"><lambert><diffuse>${tex ? `<texture texture="${esc(m)}-samp" texcoord="UVMap"/>` : '<color>0.8 0.8 0.8 1</color>'}</diffuse></lambert></technique>
    </profile_COMMON></effect>`);
  }
  parts.push('  </library_effects>\n  <library_materials>');
  for (const m of mats) parts.push(`    <material id="${esc(m)}" name="${esc(m)}"><instance_effect url="#${esc(m)}-fx"/></material>`);
  parts.push('  </library_materials>\n  <library_geometries>');
  meshes.forEach((m, i) => {
    const id = `geo${i}`;
    const vc = m.positions.length / 3;
    const tc = m.indices.length / 3;
    parts.push(`    <geometry id="${id}" name="${esc(m.name)}"><mesh>
      <source id="${id}-pos"><float_array id="${id}-pos-a" count="${vc * 3}">${fmt(m.positions, 3)}</float_array><technique_common><accessor source="#${id}-pos-a" count="${vc}" stride="3"><param name="X" type="float"/><param name="Y" type="float"/><param name="Z" type="float"/></accessor></technique_common></source>
      <source id="${id}-nrm"><float_array id="${id}-nrm-a" count="${vc * 3}">${fmt(m.normals, 3)}</float_array><technique_common><accessor source="#${id}-nrm-a" count="${vc}" stride="3"><param name="X" type="float"/><param name="Y" type="float"/><param name="Z" type="float"/></accessor></technique_common></source>
      <source id="${id}-uv"><float_array id="${id}-uv-a" count="${vc * 2}">${fmt(m.uvs, 4)}</float_array><technique_common><accessor source="#${id}-uv-a" count="${vc}" stride="2"><param name="S" type="float"/><param name="T" type="float"/></accessor></technique_common></source>
      <vertices id="${id}-vtx"><input semantic="POSITION" source="#${id}-pos"/><input semantic="NORMAL" source="#${id}-nrm"/><input semantic="TEXCOORD" source="#${id}-uv"/></vertices>
      <triangles material="${esc(m.material)}" count="${tc}"><input semantic="VERTEX" source="#${id}-vtx" offset="0"/><p>${m.indices.join(' ')}</p></triangles>
    </mesh></geometry>`);
  });
  parts.push('  </library_geometries>\n  <library_visual_scenes><visual_scene id="Scene" name="Scene">');
  meshes.forEach((m, i) => {
    // a trailing number in a node name is read as an LOD size by Torque
    const nodeName = `${m.name.replace(/[^A-Za-z0-9_]/g, '_')}_${i}_mesh`;
    parts.push(`    <node id="node${i}" name="${nodeName}" type="NODE"><instance_geometry url="#geo${i}"><bind_material><technique_common><instance_material symbol="${esc(m.material)}" target="#${esc(m.material)}"><bind_vertex_input semantic="UVMap" input_semantic="TEXCOORD" input_set="0"/></instance_material></technique_common></bind_material></instance_geometry></node>`);
  });
  parts.push('  </visual_scene></library_visual_scenes>\n  <scene><instance_visual_scene url="#Scene"/></scene>\n</COLLADA>\n');
  return parts.join('\n');
}
