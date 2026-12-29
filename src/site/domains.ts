export type Domain={host:string;proof:string;target:string;status:'dns'|'pending'|'active'|'removing';records?:{name:string;value:string}[]};
export type DomainAction={action:'add';host:string}|{action:'check'|'remove';proof:string};
