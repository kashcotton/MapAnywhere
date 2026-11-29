export function writeOBJ(meshes, matTextures, mtlName = 'scene.mtl') {
  const lines = [`# MapAnywhere export`, `mtllib ${mtlName}`];
  let base = 1;
  for (const m of meshes) {
    const p = m.positions, n = m.normals, uv = m.uvs;
    const vc = p.length / 3;
    lines.push(`o ${m.name}`);
    for (let i = 0; i < vc; i++) lines.push(`v ${p[3 * i].toFixed(3)} ${p[3 * i + 2].toFixed(3)} ${(-p[3 * i + 1]).toFixed(3)}`);
    for (let i = 0; i < vc; i++) lines.push(`vt ${uv[2 * i].toFixed(4)} ${uv[2 * i + 1].toFixed(4)}`);
    for (let i = 0; i < vc; i++) lines.push(`vn ${n[3 * i].toFixed(3)} ${n[3 * i + 2].toFixed(3)} ${(-n[3 * i + 1]).toFixed(3)}`);
    lines.push(`usemtl ${m.material}`);
    const I = m.indices;
    for (let t = 0; t < I.length; t += 3) {
      const a = I[t] + base, b = I[t + 1] + base, c = I[t + 2] + base;
      lines.push(`f ${a}/${a}/${a} ${b}/${b}/${b} ${c}/${c}/${c}`);
    }
    base += vc;
  }
  const mats = [...new Set(meshes.map((m) => m.material))];
  const mtl = mats.map((m) => `newmtl ${m}\nKd 1 1 1\n${matTextures[m] ? `map_Kd ${matTextures[m]}\n` : ''}`).join('\n');
  return { obj: lines.join('\n') + '\n', mtl };
}
