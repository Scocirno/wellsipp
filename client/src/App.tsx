import { Layout, Menu, theme } from "antd";
import { Link, Navigate, Route, Routes, useLocation } from "react-router-dom";
import { FileTextOutlined, PlayCircleOutlined } from "@ant-design/icons";
import ScenariosPage from "./pages/ScenariosPage";
import RunPage from "./pages/RunPage";

const { Header, Content } = Layout;

function AppMenu() {
  const location = useLocation();
  const selected =
    location.pathname.startsWith("/run") ? ["/run"] : ["/scenarios"];

  return (
    <Menu
      theme="dark"
      mode="horizontal"
      selectedKeys={selected}
      items={[
        {
          key: "/scenarios",
          icon: <FileTextOutlined />,
          label: <Link to="/scenarios">脚本管理</Link>,
        },
        {
          key: "/run",
          icon: <PlayCircleOutlined />,
          label: <Link to="/run">运行脚本</Link>,
        },
      ]}
      style={{ flex: 1, minWidth: 0 }}
    />
  );
}

export default function App() {
  const { token } = theme.useToken();

  return (
    <Layout style={{ minHeight: "100%" }}>
      <Header
        style={{
          display: "flex",
          alignItems: "center",
          gap: 24,
          paddingInline: 16,
        }}
      >
        <span style={{ color: token.colorWhite, fontWeight: 600, whiteSpace: "nowrap" }}>
          SIPp 压测控制台
        </span>
        <AppMenu />
      </Header>
      <Content style={{ padding: 24, background: token.colorBgLayout }}>
        <Routes>
          <Route path="/" element={<Navigate to="/scenarios" replace />} />
          <Route path="/scenarios" element={<ScenariosPage />} />
          <Route path="/run" element={<RunPage />} />
          <Route path="*" element={<Navigate to="/scenarios" replace />} />
        </Routes>
      </Content>
    </Layout>
  );
}
