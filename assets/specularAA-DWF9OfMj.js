import{E as e}from"./preload-helper-c35zNk3E.js";var t=.25,n=.18,r=`float geometryRoughness = max( max( dxy.x, dxy.y ), dxy.z );`,i=`material.roughness = min( material.roughness, 1.0 );`,a=`material.clearcoatRoughness = min( material.clearcoatRoughness, 1.0 );`;function o(o=e.lights_physical_fragment){return o.includes(`specularAA`)||[r,i,a].some(e=>o.split(e).length!==2)?null:o.replace(r,`${r}
vec3 specularAAdx = dFdx( nonPerturbedNormal );
vec3 specularAAdy = dFdy( nonPerturbedNormal );
float specularAA = min( ${(2*t).toFixed(3)} * ( dot( specularAAdx, specularAAdx ) + dot( specularAAdy, specularAAdy ) ), ${n.toFixed(3)} );`).replace(i,`material.roughness = max( material.roughness, sqrt( sqrt( pow4( max( roughnessFactor, 0.045 ) ) + specularAA ) ) );
${i}`).replace(a,`material.clearcoatRoughness = max( material.clearcoatRoughness, sqrt( sqrt( pow4( clearcoatRoughness ) + specularAA ) ) );
${a}`)}function s(){let t=o();return t?(e.lights_physical_fragment=t,!0):!1}export{s as t};