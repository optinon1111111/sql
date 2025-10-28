import React, { useCallback, useState, useMemo } from "react";
import ReactFlow, {
  Background,
  Controls,
  MiniMap,
  addEdge,
  applyEdgeChanges,
  applyNodeChanges,
  useEdgesState,
  useNodesState,
} from "reactflow";
import "reactflow/dist/style.css";

// Default export React component
export default function SqlToDagEditor() {
  // --- Operator library (plugin-like) ---
  const operatorLibrary = useMemo(
    () => [
      {
        id: "op-extract",
        title: "Extract",
        description: "从数据源抽取数据",
        configSchema: { source: "string" },
      },
      {
        id: "op-transform",
        title: "Transform",
        description: "逻辑/计算/清洗",
        configSchema: { sql: "string" },
      },
      {
        id: "op-load",
        title: "Load",
        description: "写入目标",
        configSchema: { dest: "string" },
      },
      {
        id: "op-udf",
        title: "Custom UDF",
        description: "自定义算子插件",
        configSchema: { script: "string" },
      },
    ],
    []
  );

  // --- Templates (task templates reuse) ---
  const defaultTemplates = useMemo(
    () => [
      {
        id: "tpl-etl",
        name: "ETL: Extract->Transform->Load",
        nodes: [
          { type: "op-extract", label: "Extract" },
          { type: "op-transform", label: "Transform" },
          { type: "op-load", label: "Load" },
        ],
      },
    ],
    []
  );

  const [templates, setTemplates] = useState(defaultTemplates);

  // --- React Flow state ---
  const [nodes, setNodes, onNodesChange] = useNodesState([]);
  const [edges, setEdges, onEdgesChange] = useEdgesState([]);

  // --- simple SQL parser ---
  // Purpose: parse multiple simple SELECT/CTE statements and produce basic DAG
  // This is NOT a full SQL parser. It extracts statement-level dependencies by table names.
  function parseSqlToGraph(sqlText) {
    // split statements by semicolon
    const statements = sqlText
      .split(";")
      .map((s) => s.trim())
      .filter(Boolean);

    let parsed = [];
    const tableProducer = {}; // table -> producing statement index

    statements.forEach((stmt, idx) => {
      const lower = stmt.toLowerCase();
      // try to detect "create table as select" or "insert into" or simple select with alias
      let produces = null;
      let consumes = [];

      // detect common patterns
      const ctas = lower.match(/create\s+table\s+(if\s+not\s+exists\s+)?([\w.]+)\s+as/);
      const insertInto = lower.match(/insert\s+into\s+([\w.]+)/);
      const withMatch = lower.match(/with\s+([\w_]+)\s+as\s*\(/);

      if (ctas) {
        produces = ctas[2];
      } else if (insertInto) {
        produces = insertInto[1];
      } else {
        // fallback: if statement contains "into" or "as <alias>"
        const into = lower.match(/into\s+([\w.]+)/);
        if (into) produces = into[1];
      }

      // find table names used in FROM / JOIN
      const fromJoins = [...stmt.matchAll(/from\s+([\w.]+)|join\s+([\w.]+)/gi)];
      for (const m of fromJoins) {
        const t = m[1] || m[2];
        if (t) {
          consumes.push(t.replace(/[`\"]+/g, ""));
        }
      }

      // also pick up CTE usage: WITH ... AS (SELECT ... FROM x)
      const cteMatches = [...stmt.matchAll(/with\s+([\w_]+)\s+as/gi)];
      if (cteMatches.length) {
        // we consider ctes as local producers/consumers; skip for simplicity
      }

      parsed.push({ idx, stmt, produces, consumes });

      if (produces) tableProducer[produces] = idx;
    });

    // build nodes and edges from parsed
    const nodesOut = [];
    const edgesOut = [];
    parsed.forEach((p, i) => {
      nodesOut.push({
        id: String(i),
        position: { x: 100 + i * 200, y: 100 + (i % 3) * 140 },
        data: { label: p.produces ? `${p.produces}` : `stmt_${i}`, stmt: p.stmt },
      });

      // for each consumed table, if we know its producer, add edge
      p.consumes.forEach((t) => {
        const producerIdx = tableProducer[t];
        if (producerIdx !== undefined) {
          edgesOut.push({ id: `e${producerIdx}-${i}`, source: String(producerIdx), target: String(i) });
        }
      });
    });

    return { nodesOut, edgesOut };
  }

  // --- import SQL and create nodes/edges ---
  const handleImportSql = useCallback(
    (sqlText) => {
      const { nodesOut, edgesOut } = parseSqlToGraph(sqlText);
      // convert to reactflow nodes with basic label and type
      const rfNodes = nodesOut.map((n) => ({
        id: n.id,
        position: n.position,
        data: { label: (
          <div className="p-2">
            <div className="font-medium">{n.data.label}</div>
            <div className="text-xs truncate" title={n.data.stmt}>
              {n.data.stmt}
            </div>
          </div>
        ), stmt: n.data.stmt },
      }));

      const rfEdges = edgesOut.map((e) => ({ ...e, animated: true }));

      setNodes(rfNodes);
      setEdges(rfEdges);
    },
    [setNodes, setEdges]
  );

  // --- add operator from library by drag/drop or click ---
  function createOperatorNode(op, x = 200, y = 200) {
    const id = `node_${Date.now()}`;
    return {
      id,
      position: { x, y },
      data: { label: (
        <div className="p-2">
          <div className="font-semibold">{op.title}</div>
          <div className="text-xs">{op.description}</div>
        </div>
      ), op },
    };
  }

  const handleAddOperator = (opId) => {
    const op = operatorLibrary.find((o) => o.id === opId);
    if (!op) return;
    const node = createOperatorNode(op, 250 + nodes.length * 40, 120 + nodes.length * 60);
    setNodes((nds) => nds.concat(node));
  };

  // --- save selected nodes as template ---
  const saveTemplateFromSelection = (name) => {
    // for demo, save all nodes as a template of types
    const tpl = {
      id: `tpl_${Date.now()}`,
      name,
      nodes: nodes.map((n) => ({ type: n.data.op?.id || "op-transform", label: n.data.label })),
    };
    setTemplates((t) => t.concat(tpl));
  };

  // --- apply template ---
  const applyTemplate = (tplId) => {
    const tpl = templates.find((t) => t.id === tplId);
    if (!tpl) return;
    const baseX = 50 + nodes.length * 20;
    const created = tpl.nodes.map((n, i) => ({
      id: `tplnode_${Date.now()}_${i}`,
      position: { x: baseX + i * 160, y: 80 + (nodes.length % 2) * 120 },
      data: { label: <div className="font-medium">{n.label}</div> },
    }));
    setNodes((nds) => nds.concat(created));
  };

  // --- connect on drop (simpler) ---
  const onConnect = useCallback((params) => setEdges((eds) => addEdge(params, eds)), [setEdges]);

  // --- basic UI ---
  return (
    <div className="h-screen flex bg-gray-50">
      {/* Left panel: operator library & templates */}
      <aside className="w-72 p-4 border-r bg-white">
        <h3 className="text-lg font-bold mb-2">算子库（插件）</h3>
        <div className="space-y-2">
          {operatorLibrary.map((op) => (
            <div key={op.id} className="p-2 border rounded hover:shadow-sm cursor-pointer" onClick={() => handleAddOperator(op.id)}>
              <div className="font-medium">{op.title}</div>
              <div className="text-xs text-gray-600 truncate">{op.description}</div>
            </div>
          ))}
        </div>

        <h3 className="text-lg font-bold mt-6 mb-2">任务模板</h3>
        <div className="space-y-2">
          {templates.map((t) => (
            <div key={t.id} className="flex items-center justify-between p-2 border rounded">
              <div>
                <div className="font-medium">{t.name}</div>
                <div className="text-xs text-gray-600">{t.nodes.length} nodes</div>
              </div>
              <div>
                <button className="px-2 py-1 text-sm rounded border" onClick={() => applyTemplate(t.id)}>
                  应用
                </button>
              </div>
            </div>
          ))}
        </div>

        <h3 className="text-lg font-bold mt-6 mb-2">从 SQL 导入</h3>
        <SqlImporter onImport={handleImportSql} />

        <div className="mt-4">
          <button className="w-full px-3 py-2 rounded bg-blue-600 text-white" onClick={() => saveTemplateFromSelection(`tpl_${templates.length + 1}`)}>
            保存当前为模板
          </button>
        </div>
      </aside>

      {/* Main canvas */}
      <main className="flex-1 relative">
        <ReactFlow
          nodes={nodes}
          edges={edges}
          onNodesChange={onNodesChange}
          onEdgesChange={onEdgesChange}
          onConnect={onConnect}
          fitView
        >
          <Background />
          <Controls />
          <MiniMap />
        </ReactFlow>
      </main>

      {/* Right panel: node inspector and DAG JSON */}
      <aside className="w-96 p-4 border-l bg-white">
        <h3 className="text-lg font-bold mb-2">流程 JSON / 导出</h3>
        <pre className="text-xs bg-gray-100 p-2 h-64 overflow-auto">{JSON.stringify({ nodes, edges }, null, 2)}</pre>

        <h3 className="text-lg font-bold mt-4 mb-2">快速操作</h3>
        <div className="space-y-2">
          <button
            className="w-full px-3 py-2 rounded border"
            onClick={() => {
              // simple topological ordering attempt and export as DAG tasks
              const exportTasks = nodes.map((n) => ({ id: n.id, label: n.data.label?.props?.children?.[0] || n.id, stmt: n.data.stmt }));
              alert("导出成功，控制台查看 JSON");
              // eslint-disable-next-line no-console
              console.log({ exportTasks, edges });
            }}
          >
            导出任务配置
          </button>

          <button
            className="w-full px-3 py-2 rounded border"
            onClick={() => {
              setNodes([]);
              setEdges([]);
            }}
          >
            清空画布
          </button>
        </div>
      </aside>
    </div>
  );
}

// --- SqlImporter component ---
function SqlImporter({ onImport }) {
  const [text, setText] = useState(`-- 示例: 多语句 SQL\ncreate table sales_2025 as select * from raw_sales;\ncreate table agg as select customer_id, sum(amount) as total from sales_2025 group by customer_id;\ninsert into final_table select a.customer_id, a.total from agg a join dim_customer d on a.customer_id = d.id;\n`);

  return (
    <div>
      <textarea className="w-full h-28 p-2 border rounded text-xs" value={text} onChange={(e) => setText(e.target.value)} />
      <div className="flex gap-2 mt-2">
        <button className="px-3 py-1 rounded bg-green-600 text-white" onClick={() => onImport(text)}>
          导入并生成 DAG
        </button>
        <button className="px-3 py-1 rounded border" onClick={() => setText("")}>清空</button>
      </div>
    </div>
  );
}
