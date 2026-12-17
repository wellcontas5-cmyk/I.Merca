#!/usr/bin/env python3
"""
I.Merca — Build script
Gera src/app.min.js a partir de src/app.js:
  1. Remove comentários de bloco /* ... */ e de linha // ...
  2. Colapsa whitespace excessivo
  3. Renomeia variáveis internas (ofuscação básica)
  4. Atualiza index.html para usar app.min.js

Uso:
  python3 scripts/build.py          # produção — index.html → app.min.js
  python3 scripts/build.py --dev    # desenvolvimento — index.html → app.js (reverte)
"""
import re, os, random, string, sys

DEV_MODE = '--dev' in sys.argv

SRC   = os.path.join(os.path.dirname(__file__), '..', 'src', 'app.js')
DEST  = os.path.join(os.path.dirname(__file__), '..', 'src', 'app.min.js')
HTML  = os.path.join(os.path.dirname(__file__), '..', 'src', 'index.html')

# ── 1. Ler fonte ──────────────────────────────────────────────
with open(SRC, 'r', encoding='utf-8') as f:
    code = f.read()

original_size = len(code)

# ── 2. Preservar strings literais (para não alterar conteúdo delas) ──
strings = []
def _salvar_string(m):
    idx = len(strings)
    strings.append(m.group(0))
    return f'__STR{idx}__'

# preserva template literals, strings duplas e simples
code = re.sub(r'`[^`\\]*(?:\\.[^`\\]*)*`', _salvar_string, code, flags=re.DOTALL)
code = re.sub(r'"[^"\\]*(?:\\.[^"\\]*)*"', _salvar_string, code)
code = re.sub(r"'[^'\\]*(?:\\.[^'\\]*)*'", _salvar_string, code)

# ── 3. Remover comentários de bloco /* ... */ ──────────────────
code = re.sub(r'/\*.*?\*/', '', code, flags=re.DOTALL)

# ── 4. Remover comentários de linha // ... ─────────────────────
code = re.sub(r'//[^\n]*', '', code)

# ── 5. Colapsar whitespace ─────────────────────────────────────
code = re.sub(r'\n\s*\n', '\n', code)          # linhas em branco múltiplas
code = re.sub(r'[ \t]+', ' ', code)            # espaços múltiplos → 1
code = re.sub(r' ?([\{\}\(\)\[\];,=\+\-\*/<>!&\|?:]) ?', r'\1', code)  # espaços em torno de operadores
code = re.sub(r'\n ', '\n', code)
code = re.sub(r' \n', '\n', code)
code = re.sub(r'\n+', '\n', code)
code = code.strip()

# ── 6. Restaurar strings ───────────────────────────────────────
for i, s in enumerate(strings):
    code = code.replace(f'__STR{i}__', s)

# ── 7. Ofuscação de nomes de variáveis internas ───────────────
# Renomeia variáveis locais de padrão _xxxxx (5+ chars, só internas)
# que não aparecem no HTML (data-*, id=, etc.)
_VAR_PATTERN = re.compile(r'\b(_[a-z][a-zA-Z0-9]{4,})\b')
found_vars = set(_VAR_PATTERN.findall(code))

# gera mapa de renomeação — nomes curtos aleatórios
used = set()
def _novo_nome():
    while True:
        n = '_' + ''.join(random.choices(string.ascii_lowercase, k=4))
        if n not in used:
            used.add(n)
            return n

remap = {}
# variáveis a preservar (usadas em HTML inline ou como API pública)
PRESERVAR = {
    '_srv', '_db', '_get', '_post', '_uid', '_ok', '_props',
    '_RL_MAX_FALHAS', '_RL_JANELA_S',
}
for v in sorted(found_vars):
    if v not in PRESERVAR:
        remap[v] = _novo_nome()

for original, novo in remap.items():
    code = re.sub(r'\b' + re.escape(original) + r'\b', novo, code)

# ── 8. Gravar app.min.js ───────────────────────────────────────
with open(DEST, 'w', encoding='utf-8') as f:
    f.write(code)

final_size = len(code)
reducao = 100 * (1 - final_size / original_size)
print(f'✅ app.min.js gerado  {original_size:,} → {final_size:,} bytes  ({reducao:.0f}% menor)')
print(f'   {len(remap)} variáveis internas renomeadas')

# ── 9. Atualizar index.html ───────────────────────────────────
with open(HTML, 'r', encoding='utf-8') as f:
    html = f.read()

if DEV_MODE:
    html_novo = html.replace('<script src="app.min.js"></script>',
                             '<script src="app.js"></script>')
    label_de, label_para = 'app.min.js', 'app.js'
else:
    html_novo = html.replace('<script src="app.js"></script>',
                             '<script src="app.min.js"></script>')
    label_de, label_para = 'app.js', 'app.min.js'

if html_novo != html:
    with open(HTML, 'w', encoding='utf-8') as f:
        f.write(html_novo)
    print(f'   index.html atualizado: {label_de} → {label_para}')
else:
    print(f'   index.html já aponta para {label_para}')

if DEV_MODE:
    print('\nModo dev ativo — edite app.js e recarregue o navegador.')
    print('Para publicar: python3 scripts/build.py')
else:
    print('\nPara desenvolvimento local:')
    print('  python3 scripts/build.py --dev')
