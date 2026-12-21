import type { Metadata } from "next";
import localFont from "next/font/local";
import "./globals.css";
import { ClientLayout } from "@/components/ClientLayout";

// Tipografia do redesign (especificação da prévia aprovada) SELF-HOSTED
// (P2-8 da auditoria): Plus Jakarta Sans — títulos e interface;
// JetBrains Mono — números/códigos. Nada de next/font/google: o build de
// produção NÃO pode depender de rede externa pro Google Fonts (quebrava
// em ambiente sem acesso). Os woff2 (fontes variáveis, subset latin)
// vivem em src/assets/fonts, mesmo padrão das fontes anteriores.
const jakarta = localFont({
  src: "../assets/fonts/plus-jakarta-sans-latin.woff2",
  variable: "--font-jakarta",
  weight: "400 800",
  display: "swap",
});

const jetbrainsMono = localFont({
  src: "../assets/fonts/jetbrains-mono-latin.woff2",
  variable: "--font-jetbrains",
  weight: "400 800",
  display: "swap",
});

export const metadata: Metadata = {
  title: "WhatSaas - WhatsApp Marketing Platform",
  description: "Plataforma SaaS para automação de WhatsApp Marketing com IA",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="pt-BR" className={`${jakarta.variable} ${jetbrainsMono.variable}`} suppressHydrationWarning>
      <body className={jakarta.className} suppressHydrationWarning>
        <ClientLayout>{children}</ClientLayout>
      </body>
    </html>
  );
}
