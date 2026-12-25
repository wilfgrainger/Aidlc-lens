import mermaid from 'mermaid';

/* Bundled on its own and loaded only when there is a diagram to draw. */

mermaid.initialize({
  startOnLoad: false,
  securityLevel: 'strict',
  theme: 'base',
  // A diagram's own text may not change its security settings, or the colours that come from the VS Code theme.
  secure: ['secure', 'securityLevel', 'startOnLoad', 'maxTextSize', 'maxEdges', 'suppressErrorRendering', 'theme', 'themeCSS', 'themeVariables', 'fontFamily', 'fontSize', 'look'],
});
(window as unknown as { lensMermaid: unknown }).lensMermaid = { render: (id: string, source: string) => mermaid.render(id, source) };
