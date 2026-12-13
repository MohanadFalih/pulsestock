import { BrowserRouter, Route, Routes } from "react-router-dom";
import { Toaster } from "sonner";
import Layout from "@/components/Layout";
import Overview from "@/pages/Overview";
import Products from "@/pages/Products";
import ProductDetail from "@/pages/ProductDetail";
import Decisions from "@/pages/Decisions";
import Ads from "@/pages/Ads";
import Tasks from "@/pages/Tasks";
import Finance from "@/pages/Finance";
import Profit from "@/pages/Profit";
import Inventory from "@/pages/Inventory";
import Resale from "@/pages/Resale";
import Clearance from "@/pages/Clearance";
import Guardian from "@/pages/Guardian";
import Archive from "@/pages/Archive";

export default function App() {
  return (
    <BrowserRouter>
      <Layout>
        <Routes>
          <Route path="/" element={<Guardian />} />
          <Route path="/overview" element={<Overview />} />
          <Route path="/archive" element={<Archive />} />
          <Route path="/products" element={<Products />} />
          <Route path="/products/:id" element={<ProductDetail />} />
          <Route path="/decisions" element={<Decisions />} />
          <Route path="/ads" element={<Ads />} />
          <Route path="/tasks" element={<Tasks />} />
          <Route path="/finance" element={<Finance />} />
          <Route path="/profit" element={<Profit />} />
          <Route path="/inventory" element={<Inventory />} />
          <Route path="/resale" element={<Resale />} />
          <Route path="/clearance" element={<Clearance />} />
          <Route path="*" element={<Guardian />} />
        </Routes>
      </Layout>
      <Toaster
        position="top-right"
        toastOptions={{
          style: {
            background: "#10161E",
            border: "1px solid #33414F",
            color: "#E9EFF5",
          },
        }}
      />
    </BrowserRouter>
  );
}
