import * as THREE from 'three';
import { focusTile } from './tiles';

// Six nested Web Mercator footprints. One depth pass; a missing child has
// zero weight. UVs run south from the top row of the source bitmap.
export function surface(lat: number, lon: number) {
  const root = focusTile(lat, lon, 11);
  const uniforms: Record<string, THREE.IUniform> = {};
  let declarations = '',
    layers = '';
  for (let z = 11; z <= 16; z++) {
    const { x, y } = focusTile(lat, lon, z);
    const k = 2 ** (z - 11);
    uniforms['photo' + z] = { value: null };
    uniforms['area' + z] = { value: new THREE.Vector3(root.x * k - x, root.y * k - y, 0) };
    declarations += `uniform sampler2D photo${z}; uniform vec3 area${z};\n`;
    // Constant sampler indices for WebGL2. Explicit gradients avoid invalid
    // mip derivatives at the (non-uniform) tile boundary.
    layers += `{
      vec2 p=vUV*${k}.0+area${z}.xy;
      vec2 e=min(p,1.0-p);
      float edge=min(e.x,e.y);
      if(area${z}.z>0.0 && edge>=0.0){
        vec3 c=textureGrad(photo${z},p,dx*${k}.0,dy*${k}.0).rgb;
        if(max(c.r,max(c.g,c.b))>.015){
          color=mix(color,c,hasPhoto?smoothstep(0.0,0.065,edge):1.0);
          hasPhoto=true;
        }
      }
    }\n`;
  }
  return new THREE.ShaderMaterial({
    uniforms,
    vertexShader: `
      varying vec2 vUV;
      varying float vDepth;
      varying vec3 vTerrain;
      void main(){
        vUV=vec2(uv.x,1.0-uv.y);
        vec4 p=modelViewMatrix*vec4(position,1.0);
        vDepth=-p.z;
        vTerrain=position;
        gl_Position=projectionMatrix*p;
      }`,
    fragmentShader: `
      varying vec2 vUV;
      varying float vDepth;
      varying vec3 vTerrain;
      ${declarations}
      void main(){
        vec2 dx=dFdx(vUV),dy=dFdy(vUV);
        bool hasPhoto=false;
        vec3 n=normalize(cross(dFdx(vTerrain),dFdy(vTerrain)));
        float light=.55+.55*max(0.,dot(n,normalize(vec3(-.5,.8,-.3))));
        vec3 land=mix(vec3(.15,.25,.12),vec3(.52,.47,.40),smoothstep(0.,2800.,vTerrain.y));
        vec3 color=vTerrain.y<=0. ? vec3(.04,.17,.24) : land*light;
        ${layers}
        float d=vDepth*.00012;
        gl_FragColor=vec4(mix(vec3(.565,.723,.792),color,exp(-d*d)),1.);
        #include <colorspace_fragment>
      }`,
  });
}
