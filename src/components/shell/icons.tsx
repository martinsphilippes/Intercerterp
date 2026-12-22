import {
  LayoutDashboard, ScanBarcode, WifiOff, Receipt, Undo2, Wallet, Package, ArrowLeftRight, Truck, ClipboardList, Tags, Users, ArrowDownCircle, ArrowUpCircle, LineChart,
  Landmark, CreditCard, Settings2, Factory, TrendingDown, Scale, ShoppingCart, BadgeCheck, PackageCheck, FileClock, FileText, FileCheck2, FileSignature, FileBarChart, Cog,
  BarChart3, PieChart, ShieldCheck, Building2, Monitor, Plug, DatabaseBackup, History, SlidersHorizontal, Blocks, Lock, Bell, LifeBuoy, Circle, Boxes, ListChecks, Tag, BadgePercent, MessageCircle, UserCheck, HandCoins, FilePen, ClipboardCheck, Weight, Combine, Percent, Gift,
  CalendarClock, BookOpen, FileDown, BookOpenCheck, LibraryBig, FileInput, FileSpreadsheet, Calculator, LockKeyhole, Network, RefreshCcw, Ticket,
  Store, LayoutTemplate, Brush, PackageSearch, Share2, ShoppingBag, TicketPercent, Activity, ExternalLink, Smartphone, CirclePause,
} from "lucide-react";

const MAP: Record<string, React.ComponentType<{ className?: string }>> = {
  LayoutDashboard, ScanBarcode, WifiOff, Receipt, Undo2, Wallet, Package, ArrowLeftRight, Truck, ClipboardList, Tags, Users, ArrowDownCircle, ArrowUpCircle, LineChart,
  Landmark, CreditCard, Settings2, Factory, TrendingDown, Scale, ShoppingCart, BadgeCheck, PackageCheck, FileClock, FileText, FileCheck2, FileSignature, FileBarChart, Cog,
  BarChart3, PieChart, ShieldCheck, Building2, Monitor, Plug, DatabaseBackup, History, SlidersHorizontal, Blocks, Lock, Bell, LifeBuoy, Boxes, ListChecks, Tag, BadgePercent, MessageCircle, UserCheck, HandCoins, FilePen, ClipboardCheck, Weight, Combine, Percent, Gift,
  CalendarClock, BookOpen, FileDown, BookOpenCheck, LibraryBig, FileInput, FileSpreadsheet, Calculator, LockKeyhole, Network, RefreshCcw, Ticket,
  Store, LayoutTemplate, Brush, PackageSearch, Share2, ShoppingBag, TicketPercent, Activity, ExternalLink, Smartphone, CirclePause,
};

export function NavIcon({ name, className }: { name: string; className?: string }) {
  const I = MAP[name] ?? Circle;
  return <I className={className} aria-hidden />;
}
