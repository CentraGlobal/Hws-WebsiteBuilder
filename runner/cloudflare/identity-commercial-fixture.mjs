import {handle,SupportAccounts} from './accounts.mjs';
export class Support extends SupportAccounts {
  async send(id,type,operator){await this.env.ACCOUNTS.prepare('INSERT INTO test_mail VALUES(?,?,?)').bind(id,type,Number(operator)).run();return true;}
}
export default {fetch(req,env){return handle(req,env,(email,type,otp)=>env.ACCOUNTS.prepare('INSERT INTO test_mail VALUES(?,?,?)').bind(email,type,otp??null).run());}};
