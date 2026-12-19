import { Breadcrumb, BreadcrumbItem, BreadcrumbLink } from "@chakra-ui/react";
import { Link as RouterLink } from "../runtime/router";

export interface Crumb {
  label: string;
  /** Left out on the last one: it is the page you are on. */
  to?: string;
}

/** Where you are, and a way back up: Library > All games > Hades. */
export default function Crumbs({ items }: { items: Crumb[] }) {
  return (
    <Breadcrumb mb={4} fontSize="sm" color="ink.mute" separator="/" aria-label="Breadcrumb">
      {items.map((c, i) => (
        <BreadcrumbItem key={c.label} isCurrentPage={i === items.length - 1}>
          {c.to ? (
            <BreadcrumbLink as={RouterLink} to={c.to} _hover={{ color: "ink" }} display="inline-block" py="3px">
              {c.label}
            </BreadcrumbLink>
          ) : (
            <BreadcrumbLink color="ink" noOfLines={1} maxW="320px" display="inline-block" aria-current="page">
              {c.label}
            </BreadcrumbLink>
          )}
        </BreadcrumbItem>
      ))}
    </Breadcrumb>
  );
}
